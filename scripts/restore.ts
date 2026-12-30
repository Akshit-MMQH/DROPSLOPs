// pnpm restore <folder>: puts a backup back. The database from before is kept under another name.
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { createDb, deployments } from "@dropslop/db";
import { createStorage } from "@dropslop/services";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { extract } from "tar-stream";
import { DUMP, finished, fingerprint, FORMAT, type Manifest, measure, postgresTool, SITES, type Source, TYPE_RECORD } from "./backup.ts";
import { checkApps } from "./health.ts";
import { prepareStack } from "./stack.ts";

/** Throws if a file of the backup is missing or was changed, before anything is touched. */
export async function readManifest(folder: string): Promise<Manifest> {
  const path = join(folder, "manifest.json");
  if (!existsSync(path)) throw new Error(`${folder} is not a complete backup`);
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  if (manifest.format !== FORMAT) throw new Error(`This backup has format ${manifest.format}, which this version cannot read`);
  for (const name of [DUMP, SITES]) {
    const { stream, result } = measure();
    await pipeline(createReadStream(join(folder, name)), stream.resume());
    if (result().sha256 !== manifest.files[name]?.sha256) throw new Error(`${name} is damaged: its checksum does not match`);
  }
  return manifest;
}

/** Returns the new name of the old database, and how many sites had no files in the backup. */
export async function restoreBackup(folder: string, target: Source, now = new Date()) {
  const { storage, bucket } = target;
  const url = new URL(target.databaseUrl);
  const name = url.pathname.slice(1);
  if (!/^[a-z0-9_]+$/i.test(name)) throw new Error("The database name may only have letters, digits and underscores");
  const restoring = `${name}_restoring`;
  const before = `${name}_before_${now.toISOString().slice(0, 19).replace(/\D/g, "")}`;

  url.pathname = "postgres";
  const admin = createDb(url.href);
  try {
    // Restored next to the current one, so that a failure changes nothing.
    await admin.$client.query(`drop database if exists "${restoring}" with (force)`);
    await admin.$client.query(`create database "${restoring}"`);
    const restore = postgresTool(["pg_restore", "--no-owner", "--exit-on-error", `--dbname=${restoring}`], target.databaseUrl, "pipe");
    const done = finished(restore, "pg_restore");
    done.catch(() => {});
    restore.stdout?.resume();
    // If it stops early, its exit code says more than the broken pipe.
    await pipeline(createReadStream(join(folder, DUMP)), restore.stdin as Writable).catch(() => {});
    await done;

    const restored = new Set<string>();
    const archive = extract();
    const reading = pipeline(createReadStream(join(folder, SITES)), archive);
    reading.catch(() => {});
    for await (const entry of archive) {
      const { name: Key, size = 0, pax } = entry.header as typeof entry.header & { pax?: Record<string, string> };
      if (!/^deployments\/[0-9a-f-]{36}\/./.test(Key)) throw new Error(`Unexpected file in the backup: ${Key}`);
      const chunks: Buffer[] = [];
      for await (const chunk of entry) chunks.push(chunk as Buffer);
      await storage.send(
        new PutObjectCommand({ Bucket: bucket, Key, Body: Buffer.concat(chunks, size), ContentType: pax?.[TYPE_RECORD] }),
      );
      restored.add(Key.split("/")[1]!);
    }
    await reading;

    url.pathname = restoring;
    const db = createDb(url.href);
    let missing: string[];
    try {
      // The storage cleanup may have removed old sites while the backup was being made.
      const ready = await db
        .select({ id: deployments.id })
        .from(deployments)
        .where(and(eq(deployments.status, "ready"), isNull(deployments.filesDeletedAt)));
      missing = ready.map(({ id }) => id).filter((id) => !restored.has(id));
      if (missing.length > 0) {
        await db.update(deployments).set({ filesDeletedAt: now }).where(inArray(deployments.id, missing));
      }
    } finally {
      await db.$client.end();
    }

    await admin.$client.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1", [name]);
    await admin.$client.query(`alter database "${name}" rename to "${before}"`);
    await admin.$client.query(`alter database "${restoring}" rename to "${name}"`);
    return { before, files: restored.size, missing: missing.length };
  } finally {
    await admin.$client.end();
  }
}

async function main() {
  const [path] = process.argv.slice(2).filter((argument) => argument !== "--");
  if (!path) throw new Error("Say which backup to restore: pnpm restore backups/<folder>");
  const folder = resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const manifest = await readManifest(folder);
  const env = await prepareStack();
  if (await checkApps({ quiet: true, any: true })) throw new Error("Stop DROPSLOP first. It must not run during a restore.");
  if (fingerprint(env.ENCRYPTION_KEY) !== manifest.keyFingerprint) {
    console.warn("ENCRYPTION_KEY in .env is not the one this backup was made with, so its variables cannot be read.");
    console.warn("If you still have the old key, put it into .env. Otherwise, enter the variables again.");
  }
  const storage = createStorage(env);
  const source = { databaseUrl: env.DATABASE_URL, storage, bucket: env.S3_BUCKET, encryptionKey: env.ENCRYPTION_KEY };
  const { before, files, missing } = await restoreBackup(folder, source);
  storage.destroy();
  console.log(`Restored the backup of ${manifest.createdAt} with the files of ${files} deployments.`);
  if (missing > 0) console.log(`${missing} deployments had no files in it. They are marked as cleaned up.`);
  console.log(`The database from before is still there, as ${before}. Start DROPSLOP again with pnpm start or pnpm dev.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
