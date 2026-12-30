import { DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { buildLogs, type Db, dependencyCaches, deployments, projects, sessions } from "@dropslop/db";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { deleteUpload, type Storage } from "./storage.ts";

export interface CleanupOptions {
  /** Successful deployments of each project that keep their files. The live one always does. */
  keepDeployments: number;
  /** Logs and unused dependency caches older than this are removed. */
  keepDays: number;
}

export interface CleanupReport {
  sites: number;
  logs: number;
  caches: number;
  /** Files that nothing refers to, such as those of a deleted project. */
  orphans: number;
}

/**
 * Removes what is no longer needed. The database is changed first, and the files follow. If this
 * stops in between, the next run finds the files as orphans.
 *
 * Must not run during a build, which stores files before the database knows about them.
 */
export async function cleanUp(
  { db, storage }: { db: Db; storage: Storage },
  { keepDeployments, keepDays }: CleanupOptions,
): Promise<CleanupReport> {
  const isLive = sql`exists (select 1 from ${projects} where ${projects.activeDeploymentId} = ${deployments.id})`;
  const tooOld = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);

  const ranked = db
    .select({
      id: deployments.id,
      rank: sql`row_number() over (partition by ${deployments.projectId} order by ${deployments.createdAt} desc)`.as("rank"),
    })
    .from(deployments)
    .where(and(eq(deployments.status, "ready"), isNull(deployments.filesDeletedAt)))
    .as("ranked");
  const surplus = db.select({ id: ranked.id }).from(ranked).where(sql`${ranked.rank} > ${keepDeployments}`);
  const sites = await db
    .update(deployments)
    .set({ filesDeletedAt: new Date() })
    .where(and(inArray(deployments.id, surplus), sql`not ${isLive}`))
    .returning({ id: deployments.id });
  for (const { id } of sites) await deleteUpload(storage, id);

  const logs = await db
    .update(deployments)
    .set({ logsDeletedAt: new Date() })
    .where(and(lt(deployments.finishedAt, tooOld), isNull(deployments.logsDeletedAt), sql`not ${isLive}`))
    .returning({ id: deployments.id });
  // Not only those from above, in case an earlier run stopped halfway.
  await db.delete(buildLogs).where(
    inArray(buildLogs.deploymentId, db.select({ id: deployments.id }).from(deployments).where(sql`${deployments.logsDeletedAt} is not null`)),
  );

  const caches = await db
    .delete(dependencyCaches)
    .where(lt(dependencyCaches.lastUsedAt, tooOld))
    .returning({ key: dependencyCaches.key });
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));

  const orphans = await removeOrphans(db, storage);
  return { sites: sites.length, logs: logs.length, caches: caches.length, orphans };
}

/** Compares storage with the database. Also fills in the size of sites from before it was recorded. */
async function removeOrphans(db: Db, { client, bucket }: Storage): Promise<number> {
  const known = await db
    .select({ id: deployments.id, status: deployments.status, deleted: deployments.filesDeletedAt, bytes: deployments.outputBytes })
    .from(deployments);
  // Files of a deployment that is not done are left alone, whatever happened to it.
  const keep = new Map(known.filter(({ status, deleted }) => status !== "failed" && !deleted).map((row) => [row.id, row]));
  const caches = await db.select({ projectId: dependencyCaches.projectId, key: dependencyCaches.key }).from(dependencyCaches);
  const cacheKeys = new Set(caches.map(({ projectId, key }) => `cache/${projectId}/${key}.tar`));

  const sizes = new Map<string, number>();
  let removed = 0;
  for (const prefix of ["deployments/", "cache/"]) {
    let token: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
      for (const { Key = "", Size = 0 } of page.Contents ?? []) {
        const id = Key.split("/")[1] ?? "";
        if (prefix === "cache/" ? cacheKeys.has(Key) : keep.has(id)) {
          if (prefix === "deployments/") sizes.set(id, (sizes.get(id) ?? 0) + Size);
          continue;
        }
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
        removed += 1;
      }
      token = page.NextContinuationToken;
    } while (token);
  }
  for (const [id, bytes] of sizes) {
    const row = keep.get(id);
    if (row?.status === "ready" && row.bytes === null) {
      await db.update(deployments).set({ outputBytes: bytes }).where(eq(deployments.id, id));
    }
  }
  return removed;
}
