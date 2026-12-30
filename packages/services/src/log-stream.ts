import { buildLogs, type Db, deployments } from "@dropslop/db";
import { and, asc, eq, gt, max } from "drizzle-orm";
import type { Redis } from "ioredis";

// Each deployment has one Redis stream. The entry for line N has the id "N-0", so a sequence
// number is all that is needed to continue reading, from either Redis or Postgres.

const ACTIVE_TTL_SECONDS = 24 * 60 * 60;
const FINISHED_TTL_SECONDS = 10 * 60;
const PAGE_SIZE = 1000;
const FINISHED = ["ready", "failed", "canceled"];

type Row = typeof buildLogs.$inferSelect;

export interface LogLine {
  /** Counts up from 1 within a deployment, without gaps. */
  seq: number;
  time: string;
  stage: Row["stage"];
  stream: Row["stream"];
  message: string;
}

export type LogEvent =
  | { type: "line"; line: LogLine }
  /** The deployment has changed: a stage started or finished, or the build ended. */
  | { type: "status"; status: DeploymentStatus }
  /** Nothing happened for a while. Lets the receiver tell a quiet build from a dead connection. */
  | { type: "idle" }
  | { type: "end"; status: string; errorReason: string | null };

const statusColumns = {
  status: deployments.status,
  stageTimings: deployments.stageTimings,
  errorReason: deployments.errorReason,
  cache: deployments.cache,
  finishedAt: deployments.finishedAt,
};
export type DeploymentStatus = Pick<typeof deployments.$inferSelect, keyof typeof statusColumns>;

export const logStreamKey = (deploymentId: string) => `dropslop:logs:${deploymentId}`;

export function toRow(deploymentId: string, line: LogLine): typeof buildLogs.$inferInsert {
  const { seq, stage, stream, message } = line;
  return { deploymentId, seq, stage, stream, message, createdAt: new Date(line.time) };
}

/** Adds lines to the live stream. */
export async function publishLines(redis: Redis, deploymentId: string, lines: LogLine[]) {
  const key = logStreamKey(deploymentId);
  const pipeline = redis.pipeline();
  for (const line of lines) pipeline.xadd(key, `${line.seq}-0`, "line", JSON.stringify(line));
  pipeline.expire(key, ACTIVE_TTL_SECONDS);
  await pipeline.exec();
}

/** Tells readers that the deployment has finished. Call after its final status is saved. */
export async function publishEnd(redis: Redis, deploymentId: string) {
  const key = logStreamKey(deploymentId);
  // "*" could be lower than the last id only if there were trillions of lines.
  await redis.pipeline().xadd(key, "*", "end", "1").expire(key, FINISHED_TTL_SECONDS).exec();
}

function parseEntries(entries: [id: string, fields: string[]][]): (LogLine | "end")[] {
  return entries.map(([, [field, value]]) => (field === "line" ? JSON.parse(value ?? "") : "end"));
}

/** Copies lines that a crashed worker published but did not save from Redis to Postgres. */
export async function saveUnsavedLines(db: Db, redis: Redis, deploymentId: string) {
  const [saved] = await db
    .select({ seq: max(buildLogs.seq) })
    .from(buildLogs)
    .where(eq(buildLogs.deploymentId, deploymentId));
  const entries = await redis.xrange(logStreamKey(deploymentId), `(${saved?.seq ?? 0}-0`, "+");
  const lines = parseEntries(entries).filter((entry) => entry !== "end");
  for (let i = 0; i < lines.length; i += PAGE_SIZE) {
    const rows = lines.slice(i, i + PAGE_SIZE).map((line) => toRow(deploymentId, line));
    await db.insert(buildLogs).values(rows).onConflictDoNothing();
  }
}

/** Reads one page of saved lines. */
export async function readSavedLines(db: Db, deploymentId: string, after: number): Promise<LogLine[]> {
  const rows = await db
    .select()
    .from(buildLogs)
    .where(and(eq(buildLogs.deploymentId, deploymentId), gt(buildLogs.seq, after)))
    .orderBy(asc(buildLogs.seq))
    .limit(PAGE_SIZE);
  return rows.map(({ seq, createdAt, stage, stream, message }) => ({
    seq,
    time: createdAt.toISOString(),
    stage,
    stream,
    message,
  }));
}

/**
 * Yields every line after the given sequence number, in order and exactly once, and follows the
 * build until it finishes. Redis makes it fast; Postgres makes it complete. If Redis is down or
 * has lost lines, they are read from Postgres instead.
 */
export async function* followLog(options: {
  db: Db;
  redis: Redis;
  deploymentId: string;
  after: number;
  signal: AbortSignal;
  idleMs?: number;
}): AsyncGenerator<LogEvent> {
  const { db, deploymentId, signal, idleMs = 5000 } = options;
  const key = logStreamKey(deploymentId);
  let last = options.after;
  let stage: LogLine["stage"] | undefined;
  let sentStatus = "";

  const readStatus = async () => {
    const [row] = await db.select(statusColumns).from(deployments).where(eq(deployments.id, deploymentId));
    return row;
  };
  const isNew = (status: DeploymentStatus) => {
    const json = JSON.stringify(status);
    const changed = json !== sentStatus;
    sentStatus = json;
    return changed;
  };

  // A blocking read occupies its connection, so each reader needs its own.
  const redis = options.redis.duplicate({ maxRetriesPerRequest: 1 });
  redis.on("error", () => {}); // Reported by the main connection. Reads fail and are retried below.
  const stop = () => redis.disconnect();
  signal.addEventListener("abort", stop, { once: true });

  try {
    while (!signal.aborted) {
      // The status has to be read before the lines: all lines are saved before the final status
      // is, so if it is final here, the lines that follow are all there are.
      const deployment = await readStatus();
      if (deployment && isNew(deployment)) yield { type: "status", status: deployment };

      for (;;) {
        const lines = await readSavedLines(db, deploymentId, last);
        for (const line of lines) {
          last = line.seq;
          stage = line.stage;
          yield { type: "line", line };
        }
        if (lines.length < PAGE_SIZE) break;
      }

      if (!deployment || FINISHED.includes(deployment.status)) {
        yield {
          type: "end",
          status: deployment?.status ?? "deleted",
          errorReason: deployment?.errorReason ?? null,
        };
        return;
      }

      live: while (!signal.aborted) {
        let reply: Awaited<ReturnType<Redis["xread"]>>;
        try {
          reply = await redis.xread("COUNT", PAGE_SIZE, "BLOCK", idleMs, "STREAMS", key, `${last}-0`);
        } catch {
          if (signal.aborted) return;
          yield { type: "idle" };
          await pause(1000, signal);
          break;
        }
        if (!reply?.[0]) {
          yield { type: "idle" };
          break; // Check the status, in case the worker crashed before it could announce the end
        }
        for (const entry of parseEntries(reply[0][1])) {
          // After "end", or a missing line, continue from Postgres. The line may take a moment
          // to be saved there.
          if (entry === "end" || entry.seq !== last + 1) {
            await pause(200, signal);
            break live;
          }
          // Each stage saves its times before it logs anything, so its first line is the moment
          // to pass them on.
          if (entry.stage !== stage) {
            stage = entry.stage;
            const status = await readStatus();
            if (status && isNew(status)) yield { type: "status", status };
          }
          last = entry.seq;
          yield { type: "line", line: entry };
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    redis.disconnect();
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
