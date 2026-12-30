// pnpm backup: saves the database and the files of all sites in a new folder.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { GetObjectCommand, ListObjectsV2Command, NoSuchKey, type S3Client } from "@aws-sdk/client-s3";
import { loadEnv } from "@dropslop/config";
import { createStorage, serviceKeys } from "@dropslop/services";
import { pack } from "tar-stream";
import { root } from "./stack.ts";

export const FORMAT = 1;
export const DUMP = "database.dump";
export const SITES = "sites.tar";
/** Keeps the type of a file, which a tar archive has no field for. */
export const TYPE_RECORD = "DROPSLOP.type";

export interface Source {
  databaseUrl: string;
  storage: S3Client;
  bucket: string;
  encryptionKey: string;
}

export interface Manifest {
  format: number;
  createdAt: string;
  files: Record<string, { bytes: number; sha256: string }>;
  siteFiles: number;
  /** Tells whether the key in .env is the one that the saved variables were encrypted with. */
  keyFingerprint: string;
}

export const fingerprint = (key: string) => createHash("sha256").update(`dropslop:${key}`).digest("hex").slice(0, 16);

/** Runs a Postgres tool inside its container, so that it always has the right version. */
export function postgresTool(command: string[], databaseUrl: string, input: "ignore" | "pipe"): ChildProcess {
  const user = decodeURIComponent(new URL(databaseUrl).username);
  const [tool = "", ...args] = command;
  return spawn("docker", ["compose", "exec", "--no-TTY", "postgres", tool, `--username=${user}`, ...args], {
    cwd: root,
    stdio: [input, "pipe", "inherit"],
    windowsHide: true,
  });
}

export async function finished(child: ChildProcess, name: string) {
  const code = child.exitCode ?? (await once(child, "close"))[0];
  if (code !== 0) throw new Error(`${name} failed (exit code ${code})`);
}

/** Passes data on, and measures it. */
export function measure() {
  const hash = createHash("sha256");
  let bytes = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  });
  return { stream, result: () => ({ bytes, sha256: hash.digest("hex") }) };
}

const names = (directory: string) =>
  existsSync(directory) ? readdirSync(directory).filter((name) => /^\d{4}-\d{2}-\d{2}T\d{6}Z$/.test(name)).sort() : [];

/** When the newest complete backup was made, in milliseconds. 0 if there is none. */
export function lastBackup(directory: string): number {
  const name = names(resolve(root, directory)).at(-1);
  return name ? Date.parse(name.replace(/(\d{2})(\d{2})(\d{2})Z$/, "$1:$2:$3Z")) : 0;
}

/** Returns the folder of the new backup. Afterwards, only the newest `keep` are left. */
export async function createBackup(source: Source, directory: string, keep: number, now = new Date()): Promise<string> {
  const { databaseUrl, storage, bucket } = source;
  const folder = join(directory, `${now.toISOString().slice(0, 19).replaceAll(":", "")}Z`);
  // Gets its real name at the end, so that half a backup never looks like one.
  const partial = `${folder}.partial`;
  mkdirSync(partial, { recursive: true, mode: 0o700 });
  try {
    const files: Manifest["files"] = {};
    const save = async (name: string, content: Readable) => {
      const { stream, result } = measure();
      await pipeline(content, stream, createWriteStream(join(partial, name), { mode: 0o600 }));
      files[name] = result();
    };

    // The database comes first. A site that is deployed after it has files too many, which do no harm.
    const dump = postgresTool(
      [
        "pg_dump",
        "--format=custom",
        // Everyone signs in again, and caches fill themselves.
        "--exclude-table-data=sessions",
        "--exclude-table-data=dependency_caches",
        new URL(databaseUrl).pathname.slice(1),
      ],
      databaseUrl,
      "ignore",
    );
    const done = finished(dump, "pg_dump");
    done.catch(() => {});
    await save(DUMP, dump.stdout as Readable);
    await done;

    let siteFiles = 0;
    const archive = pack();
    const fill = (async () => {
      let token: string | undefined;
      do {
        const page = await storage.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: "deployments/", ContinuationToken: token }),
        );
        for (const { Key = "" } of page.Contents ?? []) {
          const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key })).catch((error) => {
            if (error instanceof NoSuchKey) return null; // Cleaned up since the list was made
            throw error;
          });
          if (!object) continue;
          const pax = { [TYPE_RECORD]: object.ContentType ?? "application/octet-stream" };
          const entry = archive.entry({ name: Key, size: object.ContentLength ?? 0, pax } as Parameters<typeof archive.entry>[0]);
          await pipeline(object.Body as Readable, entry);
          siteFiles += 1;
        }
        token = page.NextContinuationToken;
      } while (token);
      archive.finalize();
    })();
    fill.catch((error) => archive.destroy(error));
    await save(SITES, archive as unknown as Readable);
    await fill;

    const manifest: Manifest = {
      format: FORMAT,
      createdAt: now.toISOString(),
      files,
      siteFiles,
      keyFingerprint: fingerprint(source.encryptionKey),
    };
    writeFileSync(join(partial, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    renameSync(partial, folder);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  for (const name of names(directory).slice(0, -keep)) rmSync(join(directory, name), { recursive: true });
  return folder;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const env = loadEnv([...serviceKeys, "ENCRYPTION_KEY", "BACKUP_DIR", "KEEP_BACKUPS"]);
  const storage = createStorage(env);
  const source = { databaseUrl: env.DATABASE_URL, storage, bucket: env.S3_BUCKET, encryptionKey: env.ENCRYPTION_KEY };
  const folder = await createBackup(source, resolve(root, env.BACKUP_DIR), env.KEEP_BACKUPS);
  storage.destroy();
  console.log(`Saved a backup to ${folder}. It does not contain ENCRYPTION_KEY, which you need to restore variables.`);
}
