import { randomBytes } from "node:crypto";
import { loadEnv } from "@dropslop/config";
import { createDb, type Db, runMigrations, users } from "@dropslop/db";
import { type BuildJob, createVault } from "@dropslop/services";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { type ApiOptions, createApp } from "../src/app.ts";

/** Creates an empty database next to the development one. Replaces the one from the last run. */
export async function createTestDb(name: string): Promise<Db> {
  const url = new URL(loadEnv(["DATABASE_URL"]).DATABASE_URL);
  const admin = createDb(url.href);
  await admin.$client.query(`drop database if exists ${name} with (force)`);
  await admin.$client.query(`create database ${name}`);
  await admin.$client.end();
  url.pathname = name;
  const db = createDb(url.href);
  await runMigrations(db);
  return db;
}

export const quotas = { activeBuilds: 3, buildsPerDay: 5, buildMinutesPerDay: 60, projects: 2, storageMb: 100 };
export const workspaceQuotas = { perUser: 3, awake: 2 };
export const sha = "a".repeat(40);

/** The whole API with every check in place. Builds are only collected in `queued`. */
export function createTestApp(db: Db, options: Partial<ApiOptions> & { queued?: string[] } = {}) {
  const queue = { add: async (_name: string, job: BuildJob) => options.queued?.push(job.deploymentId) };
  return createApp({
    db,
    redis: null as unknown as Redis,
    queue: queue as unknown as Queue<BuildJob>,
    vault: createVault(randomBytes(32).toString("base64")),
    addresses: { dashboard: new URL("http://127.0.0.1:3000"), sites: new URL("http://localhost:4002"), isPublic: false },
    signIn: null,
    quotas,
    workspaceQuotas,
    health: async () => ({ service: "api", status: "ok", checks: {} }),
    fetchRefs: async () => ({ defaultBranch: "main", branches: new Map([["main", sha]]) }),
    ...options,
  });
}

/** The user that everything belongs to when nobody has to sign in. */
export async function localUser(db: Db): Promise<string> {
  const [user] = await db.insert(users).values({ email: "local@dropslop.invalid" }).returning();
  return user!.id;
}
