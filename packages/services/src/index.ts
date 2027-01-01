import {
  CreateBucketCommand,
  HeadBucketCommand,
  NotFound,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Env } from "@dropslop/config";
import { createDb } from "@dropslop/db";
import { Redis } from "ioredis";
import { type Check, runChecks } from "./health.ts";

export * from "./build-log.ts";
export * from "./github.ts";
export * from "./health.ts";
export * from "./log-stream.ts";
export * from "./queue.ts";
export * from "./rate-limit.ts";
export * from "./redact.ts";
export * from "./site-server.ts";
export * from "./vault.ts";
export * from "./workspaces.ts";

export const serviceKeys = [
  "DATABASE_URL",
  "REDIS_URL",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
] as const satisfies (keyof Env)[];

type ServiceEnv = Pick<Env, (typeof serviceKeys)[number]>;

export function createStorage(env: ServiceEnv, maxSockets = 50) {
  return new S3Client({
    requestHandler: { httpAgent: { maxSockets }, connectionTimeout: 5000 },
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
    forcePathStyle: true,
  });
}

export async function ensureBucket(storage: S3Client, bucket: string) {
  try {
    await storage.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (!(error instanceof NotFound)) throw error;
    await storage.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export function createRedis(url: string) {
  const redis = new Redis(url);
  redis.on("error", (error) => console.error("redis:", error.message));
  return redis;
}

/** Connections to Postgres, Redis and object storage, shared by the API and the worker. */
export function connectServices(env: ServiceEnv, options: { storageSockets?: number } = {}) {
  const db = createDb(env.DATABASE_URL);
  const redis = createRedis(env.REDIS_URL);
  const storage = createStorage(env, options.storageSockets);

  return {
    db,
    redis,
    storage,
    health: (service: string, extraChecks: Record<string, Check> = {}) =>
      runChecks(service, {
        // Reads a real table, so a missing migration also fails the check.
        postgres: () => db.execute("select 1 from deployments limit 1"),
        redis: () => redis.ping(),
        storage: (signal) =>
          storage.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }), { abortSignal: signal }),
        ...extraChecks,
      }),
    async close() {
      redis.disconnect();
      storage.destroy();
      await db.$client.end();
    },
  };
}
