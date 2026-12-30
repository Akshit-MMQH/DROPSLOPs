import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { type CacheReport, type Db, dependencyCaches } from "@dropslop/db";
import { and, desc, eq } from "drizzle-orm";
import type { BuildContainer } from "./container.ts";
import type { BuildPlan } from "./detect.ts";
import type { Storage } from "./storage.ts";

// Holds the packages that were downloaded, not node_modules. The package manager still does a real
// install: it checks every package against the lockfile and runs the install scripts.

/** Change this when the contents of a cache change, so that old ones are not used. */
const FORMAT = 1;
const KEEP_PER_PROJECT = 3;
const HOME = "/workspace/home";
const PATHS = {
  npm: [".npm/_cacache"],
  pnpm: [".local/share/pnpm/store", "corepack"],
  yarn: [".cache/yarn", ".yarn/berry/cache", "corepack"],
};

export interface CacheIdentity {
  /** With its version, for example "pnpm@10". */
  packageManager: string;
  nodeVersion: string;
  lockfileHash: string;
}

export function cacheKey({ packageManager, nodeVersion, lockfileHash }: CacheIdentity): string {
  return createHash("sha256")
    .update(JSON.stringify([FORMAT, packageManager, nodeVersion, lockfileHash]))
    .digest("hex");
}

/** Reads what the cache depends on. Null without a lockfile, since an install could then change any time. */
export async function identify(
  box: BuildContainer,
  plan: BuildPlan,
  cwd: string,
  signal: AbortSignal,
): Promise<CacheIdentity | null> {
  if (!plan.lockfile) return null;
  // Nothing from the repository has run yet, so these answers can be trusted.
  const [hash, node] = await Promise.all([
    box.read(["sha256sum", "--", plan.lockfile], { cwd, signal }),
    box.read(["node", "--version"], { signal }),
  ]);
  const lockfileHash = /^\\?([0-9a-f]{64}) /.exec(hash ?? "")?.[1];
  if (!lockfileHash || !node) return null;
  return { packageManager: plan.packageManagerVersion, nodeVersion: node.trim(), lockfileHash };
}

export class DependencyCache {
  private readonly db: Db;
  private readonly storage: Storage;
  private readonly projectId: string;
  private readonly identity: CacheIdentity;
  private readonly key: string;
  private readonly maxBytes: number;

  constructor(options: { db: Db; storage: Storage; projectId: string; identity: CacheIdentity; maxMb: number }) {
    this.db = options.db;
    this.storage = options.storage;
    this.projectId = options.projectId;
    this.identity = options.identity;
    this.key = cacheKey(options.identity);
    this.maxBytes = options.maxMb * 1024 * 1024;
  }

  /** Fills the container from the cache. Null if there is none, or if it cannot be used. */
  async restore(box: BuildContainer, signal: AbortSignal): Promise<{ bytes: number; coldInstallMs: number } | null> {
    const [entry] = await this.db
      .update(dependencyCaches)
      .set({ lastUsedAt: new Date() })
      .where(this.matches(this.key))
      .returning();
    if (!entry) return null;
    try {
      const { client, bucket } = this.storage;
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: this.objectKey(this.key) }), {
        abortSignal: signal,
      });
      // Unpacked inside the container. The worker never looks into it, because code from the
      // repository could have written it.
      const code = await box.write(["tar", "--extract", "--file=-"], object.Body as Readable, { cwd: HOME, signal });
      if (code !== 0) throw new Error(`tar exited with code ${code}`);
      return { bytes: entry.bytes, coldInstallMs: entry.installMs };
    } catch (error) {
      signal.throwIfAborted();
      console.error("could not restore the dependency cache:", messageOf(error));
      await this.discard();
      // Half a cache could be worse than none.
      const paths = Object.values(PATHS).flat();
      await box.exec(["rm", "-rf", "--", ...new Set(paths)], { cwd: HOME, signal });
      return null;
    }
  }

  /**
   * Keeps what was downloaded for the next deployment. Has to run before the build, whose code could
   * change it. Returns the size, or null if it is too large or there is nothing to keep.
   */
  async save(
    box: BuildContainer,
    manager: keyof typeof PATHS,
    installMs: number,
    signal: AbortSignal,
  ): Promise<number | null> {
    const listed = await box.read(["find", ...PATHS[manager], "-maxdepth", "0"], { cwd: HOME, signal, partial: true });
    const paths = PATHS[manager].filter((path) => listed?.split("\n").includes(path));
    if (paths.length === 0) return null;

    const { output, exit } = box.stream(["tar", "--create", "--file=-", ...paths], { cwd: HOME, signal });
    exit.catch(() => {});
    let bytes = 0;
    const { maxBytes } = this;
    const limited = output.pipe(
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > maxBytes) done(new TooLarge());
          else done(null, chunk);
        },
      }),
    );
    output.once("error", (error) => limited.destroy(error));
    const { client, bucket } = this.storage;
    const upload = new Upload({ client, params: { Bucket: bucket, Key: this.objectKey(this.key), Body: limited } });
    const abort = () => void upload.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await upload.done();
      if ((await exit) !== 0) throw new Error("tar failed while reading the packages");
    } catch (error) {
      output.destroy();
      await upload.abort().catch(() => {});
      signal.throwIfAborted();
      await this.discard();
      if (error instanceof TooLarge) return null;
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }

    // Only now, so that an entry always has a complete file.
    const values = { ...this.identity, bytes, installMs, createdAt: new Date(), lastUsedAt: new Date() };
    await this.db
      .insert(dependencyCaches)
      .values({ projectId: this.projectId, key: this.key, ...values })
      .onConflictDoUpdate({ target: [dependencyCaches.projectId, dependencyCaches.key], set: values });
    await this.removeOld();
    return bytes;
  }

  /** Removes this entry, so that the next deployment starts without it. */
  async discard() {
    await this.remove(this.key);
  }

  private async removeOld() {
    const old = await this.db
      .select({ key: dependencyCaches.key })
      .from(dependencyCaches)
      .where(eq(dependencyCaches.projectId, this.projectId))
      .orderBy(desc(dependencyCaches.lastUsedAt))
      .offset(KEEP_PER_PROJECT);
    for (const { key } of old) await this.remove(key);
  }

  private async remove(key: string) {
    await this.db.delete(dependencyCaches).where(this.matches(key));
    const { client, bucket } = this.storage;
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: this.objectKey(key) }));
  }

  private matches(key: string) {
    return and(eq(dependencyCaches.projectId, this.projectId), eq(dependencyCaches.key, key));
  }

  /** The project is part of the path, so projects can never share or replace each other's packages. */
  private objectKey(key: string) {
    return `cache/${this.projectId}/${key}.tar`;
  }
}

class TooLarge extends Error {}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The time saved is measured against the install that filled the cache. It can be negative. */
export function reportHit(times: {
  bytes: number;
  coldInstallMs: number;
  restoreMs: number;
  installMs: number;
}): CacheReport {
  return { status: "hit", ...times, savedMs: times.coldInstallMs - times.restoreMs - times.installMs };
}
