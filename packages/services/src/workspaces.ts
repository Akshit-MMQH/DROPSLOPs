import { type Db, type WorkspaceStatus, workspaces } from "@dropslop/db";
import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";

export type Workspace = typeof workspaces.$inferSelect;

/** Every change of state that is allowed. Nothing else decides about this. */
export const TRANSITIONS: Readonly<Record<WorkspaceStatus, readonly WorkspaceStatus[]>> = {
  creating: ["running", "failed", "deleted"],
  running: ["sleeping", "failed", "deleted"],
  sleeping: ["waking", "deleted"],
  waking: ["running", "failed", "deleted"],
  failed: ["waking", "deleted"],
  deleted: [],
};

/** The states in which a workspace has a container, or is about to get one. */
export const AWAKE = ["creating", "waking", "running"] as const satisfies WorkspaceStatus[];

/**
 * The only way to change the state of a workspace. Returns null and changes nothing if its current
 * state does not allow it. Of several calls at the same moment, only one succeeds.
 */
export async function transition(
  db: Pick<Db, "update">,
  id: string,
  to: WorkspaceStatus,
  details: { reason?: string; clonedAt?: Date } = {},
): Promise<Workspace | null> {
  const from = (Object.keys(TRANSITIONS) as WorkspaceStatus[]).filter((status) => TRANSITIONS[status].includes(to));
  const [workspace] = await db
    .update(workspaces)
    .set({ status: to, reason: null, ...details })
    .where(and(eq(workspaces.id, id), inArray(workspaces.status, from)))
    .returning();
  return workspace ?? null;
}

export const WORKSPACE_CHANNEL = "dropslop:workspaces";

/**
 * Tells the workspace manager to look at a workspace. Call it after the database was changed. This
 * only makes things faster: the manager also compares everything by itself every 30 seconds.
 */
export async function announceWorkspace(redis: Redis, id: string) {
  if (redis.status !== "ready") return;
  await redis.publish(WORKSPACE_CHANNEL, id).catch((error) => console.error("redis:", error.message));
}
