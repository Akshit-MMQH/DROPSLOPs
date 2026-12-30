import type { Env } from "@dropslop/config";
import { type Db, dependencyCaches, deployments, projects } from "@dropslop/db";
import { count, eq, inArray, sql } from "drizzle-orm";

export const quotaKeys = [
  "MAX_ACTIVE_BUILDS",
  "MAX_BUILDS_PER_DAY",
  "MAX_BUILD_MINUTES_PER_DAY",
  "MAX_PROJECTS",
  "MAX_STORAGE_MB",
] as const satisfies (keyof Env)[];

/** What one user can use. "Per day" means in the last 24 hours. */
export interface Quotas {
  activeBuilds: number;
  buildsPerDay: number;
  buildMinutesPerDay: number;
  projects: number;
  storageMb: number;
}

export function readQuotas(env: Pick<Env, (typeof quotaKeys)[number]>): Quotas {
  return {
    activeBuilds: env.MAX_ACTIVE_BUILDS,
    buildsPerDay: env.MAX_BUILDS_PER_DAY,
    buildMinutesPerDay: env.MAX_BUILD_MINUTES_PER_DAY,
    projects: env.MAX_PROJECTS,
    storageMb: env.MAX_STORAGE_MB,
  };
}

/** The message is shown to the user. */
export class QuotaError extends Error {}

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Waits until no other request changes what this user has. Lasts until the transaction ends. */
export async function lockUser(tx: Transaction, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
}

export const ACTIVE = ["queued", "building", "deploying"] as const;

export async function readUsage(db: Db | Transaction, userId: string): Promise<Quotas> {
  const lastDay = sql`${deployments.createdAt} > now() - interval '24 hours'`;
  const started = sql`(${deployments.stageTimings} -> 'clone' ->> 'startedAt')::timestamptz`;
  const [builds] = await db
    .select({
      active: sql`count(*) filter (where ${inArray(deployments.status, [...ACTIVE])})`.mapWith(Number),
      today: sql`count(*) filter (where ${lastDay})`.mapWith(Number),
      seconds: sql`coalesce(sum(extract(epoch from coalesce(${deployments.finishedAt}, now()) - ${started}))
        filter (where ${lastDay}), 0)`.mapWith(Number),
      bytes: sql`coalesce(sum(${deployments.outputBytes}) filter (where ${deployments.filesDeletedAt} is null), 0)`.mapWith(Number),
    })
    .from(deployments)
    .innerJoin(projects, eq(projects.id, deployments.projectId))
    .where(eq(projects.ownerId, userId));
  const [caches] = await db
    .select({ bytes: sql`coalesce(sum(${dependencyCaches.bytes}), 0)`.mapWith(Number) })
    .from(dependencyCaches)
    .innerJoin(projects, eq(projects.id, dependencyCaches.projectId))
    .where(eq(projects.ownerId, userId));
  const [owned] = await db.select({ count: count() }).from(projects).where(eq(projects.ownerId, userId));
  return {
    activeBuilds: builds?.active ?? 0,
    buildsPerDay: builds?.today ?? 0,
    buildMinutesPerDay: Math.round((builds?.seconds ?? 0) / 60),
    projects: owned?.count ?? 0,
    storageMb: Math.round(((builds?.bytes ?? 0) + (caches?.bytes ?? 0)) / 1024 / 1024),
  };
}

/** Throws if the user cannot start another build now. */
export function checkQuotas(usage: Quotas, quotas: Quotas, isNewProject: boolean) {
  if (usage.activeBuilds >= quotas.activeBuilds) {
    throw new QuotaError(`You already have ${usage.activeBuilds} builds waiting or running. Try again when one is done.`);
  }
  if (usage.buildsPerDay >= quotas.buildsPerDay) {
    throw new QuotaError(`You have used your ${quotas.buildsPerDay} builds of the last 24 hours`);
  }
  if (usage.buildMinutesPerDay >= quotas.buildMinutesPerDay) {
    throw new QuotaError(`You have used your ${quotas.buildMinutesPerDay} build minutes of the last 24 hours`);
  }
  if (usage.storageMb >= quotas.storageMb) {
    throw new QuotaError(`You have used your ${quotas.storageMb} MB of storage. Delete a project to make room.`);
  }
  if (isNewProject && usage.projects >= quotas.projects) {
    throw new QuotaError(`You can have at most ${quotas.projects} projects. Delete one to make room.`);
  }
}

