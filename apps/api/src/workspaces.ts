import type { Env } from "@dropslop/config";
import { type Db, projects, type WorkspaceStatus, workspaces } from "@dropslop/db";
import {
  announceWorkspace,
  AWAKE,
  type fetchRefs,
  parseGitHubUrl,
  type RateLimiter,
  transition,
  type Workspace,
} from "@dropslop/services";
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Redis } from "ioredis";
import { z } from "zod";
import { tooMany } from "./auth.ts";
import { lockUser, QuotaError } from "./quotas.ts";

export const workspaceKeys = ["MAX_WORKSPACES", "MAX_AWAKE_WORKSPACES"] as const satisfies (keyof Env)[];

export interface WorkspaceQuotas {
  /** For each user, including those that are asleep */
  perUser: number;
  /** For everyone together */
  awake: number;
}

export const readWorkspaceQuotas = (env: Pick<Env, (typeof workspaceKeys)[number]>): WorkspaceQuotas => ({
  perUser: env.MAX_WORKSPACES,
  awake: env.MAX_AWAKE_WORKSPACES,
});

export interface WorkspaceSummary {
  id: string;
  /** The slug of its project. */
  project: string | null;
  repoUrl: string;
  branch: string;
  status: WorkspaceStatus;
  /** Why it failed, or why it fell asleep without being asked to. */
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const createBody = z.strictObject({
  /** The slug of one of the user's projects. */
  project: z.string().max(63),
  branch: z.string().min(1).max(255).optional(),
});
const idParams = z.object({ id: z.uuid() });

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Throws if too many others are awake. Nobody else can take the free place until the transaction ends. */
async function checkAwake(tx: Transaction, quotas: WorkspaceQuotas, id?: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('awake workspaces', 0))`);
  const isAwake = inArray(workspaces.status, [...AWAKE]);
  const [others] = await tx.select({ count: count() }).from(workspaces).where(and(isAwake, id ? ne(workspaces.id, id) : undefined));
  if ((others?.count ?? 0) >= quotas.awake) {
    throw new QuotaError(`Only ${quotas.awake} workspaces can be awake at the same time. Stop one and try again.`);
  }
}

export const summarizeWorkspace = (workspace: Workspace, project: string | null): WorkspaceSummary => {
  const { id, repoUrl, branch, status, reason, createdAt, updatedAt } = workspace;
  return { id, project, repoUrl, branch, status, reason, createdAt, updatedAt };
};

/** These only change the database, and tell the workspace manager about it. It does the rest. */
export function workspaceRoutes(
  app: FastifyInstance,
  options: { db: Db; redis: Redis; quotas: WorkspaceQuotas; rate: RateLimiter; fetchRefs: typeof fetchRefs },
) {
  const { db, redis, quotas, rate } = options;
  const missing = (reply: FastifyReply) => reply.code(404).send({ error: "Workspace not found" });

  /** For anything that is deleted or belongs to someone else, it is as if it did not exist. */
  const ownWorkspaces = (userId: string) => and(eq(workspaces.ownerId, userId), ne(workspaces.status, "deleted"));
  async function find(userId: string, params: unknown) {
    const { data } = idParams.safeParse(params);
    if (!data) return null;
    const [row] = await db
      .select({ workspace: workspaces, slug: projects.slug })
      .from(workspaces)
      .leftJoin(projects, eq(projects.id, workspaces.projectId))
      .where(and(ownWorkspaces(userId), eq(workspaces.id, data.id)));
    return row ?? null;
  }

  app.get("/workspaces", async (request): Promise<WorkspaceSummary[]> => {
    const rows = await db
      .select({ workspace: workspaces, slug: projects.slug })
      .from(workspaces)
      .leftJoin(projects, eq(projects.id, workspaces.projectId))
      .where(ownWorkspaces(request.userId))
      .orderBy(desc(workspaces.createdAt));
    return rows.map(({ workspace, slug }) => summarizeWorkspace(workspace, slug));
  });

  /** The workspace gateway also asks this, to find out who may connect to a workspace. */
  app.get("/workspaces/:id", async (request, reply) => {
    const found = await find(request.userId, request.params);
    return found ? summarizeWorkspace(found.workspace, found.slug) : missing(reply);
  });

  app.post("/workspaces", async (request, reply) => {
    // Before anything else, because each request makes one to GitHub.
    const wait = rate.take(request.userId);
    if (wait > 0) return tooMany(reply, wait);

    const body = createBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: z.prettifyError(body.error) });
    const isOwnProject = and(eq(projects.ownerId, request.userId), eq(projects.slug, body.data.project));
    const [project] = await db.select().from(projects).where(isOwnProject);
    const repo = project && parseGitHubUrl(project.repoUrl);
    if (!repo) return reply.code(404).send({ error: "Project not found" });

    let refs: Awaited<ReturnType<typeof fetchRefs>>;
    try {
      refs = await options.fetchRefs(repo);
    } catch (error) {
      request.log.warn(error);
      return reply.code(502).send({ error: "GitHub could not be reached. Try again." });
    }
    if (!refs) return reply.code(422).send({ error: "Repository not found, or it is private" });
    const branch = body.data.branch ?? project.productionBranch;
    if (!refs.branches.has(branch)) return reply.code(422).send({ error: "Branch not found" });

    let workspace: Workspace | undefined;
    try {
      workspace = await db.transaction(async (tx) => {
        // Otherwise requests at the same moment would all see that there is room for one more.
        await lockUser(tx, request.userId);
        const [owned] = await tx.select({ count: count() }).from(workspaces).where(ownWorkspaces(request.userId));
        if ((owned?.count ?? 0) >= quotas.perUser) {
          throw new QuotaError(`You can have at most ${quotas.perUser} workspaces. Delete one to make room.`);
        }
        await checkAwake(tx, quotas);
        // It may have been deleted since it was read. Deleting waits for the same lock.
        if ((await tx.select({ id: projects.id }).from(projects).where(isOwnProject)).length === 0) return undefined;
        const values = { ownerId: request.userId, projectId: project.id, repoUrl: repo.url, branch };
        const [created] = await tx.insert(workspaces).values(values).returning();
        return created;
      });
    } catch (error) {
      if (error instanceof QuotaError) return reply.code(429).send({ error: error.message });
      throw error;
    }
    if (!workspace) return reply.code(404).send({ error: "Project not found" });
    await announceWorkspace(redis, workspace.id);
    return reply.code(202).send(summarizeWorkspace(workspace, project.slug));
  });

  app.post("/workspaces/:id/stop", async (request, reply) => {
    const found = await find(request.userId, request.params);
    if (!found) return missing(reply);
    const workspace = await transition(db, found.workspace.id, "sleeping");
    if (!workspace) return reply.code(409).send({ error: "Only a running workspace can be stopped" });
    await announceWorkspace(redis, workspace.id);
    return summarizeWorkspace(workspace, found.slug);
  });

  app.post("/workspaces/:id/wake", async (request, reply) => {
    const wait = rate.take(request.userId);
    if (wait > 0) return tooMany(reply, wait);
    const found = await find(request.userId, request.params);
    if (!found) return missing(reply);
    let workspace: Workspace | null;
    try {
      workspace = await db.transaction(async (tx) => {
        await checkAwake(tx, quotas, found.workspace.id);
        return transition(tx, found.workspace.id, "waking");
      });
    } catch (error) {
      if (error instanceof QuotaError) return reply.code(429).send({ error: error.message });
      throw error;
    }
    if (!workspace) return reply.code(409).send({ error: "Only a workspace that is asleep or has failed can be woken" });
    await announceWorkspace(redis, workspace.id);
    return reply.code(202).send(summarizeWorkspace(workspace, found.slug));
  });

  /** Deletes its files too. */
  app.delete("/workspaces/:id", async (request, reply) => {
    const found = await find(request.userId, request.params);
    const workspace = found && (await transition(db, found.workspace.id, "deleted"));
    if (!workspace) return missing(reply);
    await announceWorkspace(redis, workspace.id);
    return reply.code(204).send();
  });
}
