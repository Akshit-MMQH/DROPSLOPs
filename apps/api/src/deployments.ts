import { randomBytes } from "node:crypto";
import { type Db, deployments, projects } from "@dropslop/db";
import {
  type BuildJob,
  enqueueBuild,
  type fetchRefs,
  type GitHubRepo,
  parseGitHubUrl,
  type RateLimiter,
  readSavedLines,
} from "@dropslop/services";
import type { Queue } from "bullmq";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { tooMany } from "./auth.ts";
import { ownsDeployment, sequence } from "./log-events.ts";
import { checkQuotas, lockUser, QuotaError, type Quotas, readUsage } from "./quotas.ts";
import type { Views } from "./views.ts";

const createBody = z.strictObject({
  repoUrl: z.string().max(200),
  branch: z.string().min(1).max(255).optional(),
  commitSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/, "must be a full 40-character commit SHA")
    .optional(),
});
const idParams = z.object({ id: z.uuid() });
const logsQuery = z.object({ after: sequence.default(0) });

/** Saves a new deployment, and its project if this is the first one. Throws a QuotaError if that is too much. */
export function createDeployment(
  db: Db,
  quotas: Quotas,
  options: { userId: string; repo: GitHubRepo; defaultBranch: string; branch: string; commitSha: string },
) {
  const { userId, repo, branch, commitSha } = options;
  return db.transaction(async (tx) => {
    // Otherwise requests at the same moment would all see that there is room for one more.
    await lockUser(tx, userId);
    let [project] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.ownerId, userId), eq(projects.repoUrl, repo.url)))
      .orderBy(asc(projects.createdAt))
      .limit(1);
    checkQuotas(await readUsage(tx, userId), quotas, !project);

    if (!project) {
      // The suffix keeps slugs unique when two owners have a repository with the same name.
      const base = repo.name.replace(/[^a-z0-9]+/g, "-").slice(0, 50).replace(/^-+|-+$/g, "") || "site";
      [project] = await tx
        .insert(projects)
        .values({
          ownerId: userId,
          name: repo.name,
          slug: `${base}-${randomBytes(4).toString("hex")}`,
          repoUrl: repo.url,
          productionBranch: options.defaultBranch,
        })
        .returning();
    }
    if (!project) throw new Error("The project was not created");
    const [deployment] = await tx.insert(deployments).values({ projectId: project.id, branch, commitSha }).returning();
    if (!deployment) throw new Error("The deployment was not created");
    return deployment;
  });
}

export function deploymentRoutes(
  app: FastifyInstance,
  options: { db: Db; queue: Queue<BuildJob>; views: Views; quotas: Quotas; rate: RateLimiter; fetchRefs: typeof fetchRefs },
) {
  const { db, queue, views, quotas, rate } = options;

  app.post("/deployments", async (request, reply) => {
    // Before anything else, because each request makes one to GitHub.
    const wait = rate.take(request.userId);
    if (wait > 0) return tooMany(reply, wait);

    const body = createBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: z.prettifyError(body.error) });

    const repo = parseGitHubUrl(body.data.repoUrl);
    if (!repo) {
      return reply.code(400).send({ error: "The repository URL must look like https://github.com/owner/repo" });
    }

    let refs: Awaited<ReturnType<typeof fetchRefs>>;
    try {
      refs = await options.fetchRefs(repo);
    } catch (error) {
      request.log.warn(error);
      return reply.code(502).send({ error: "GitHub could not be reached. Try again." });
    }
    if (!refs) return reply.code(422).send({ error: "Repository not found, or it is private" });

    const branch = body.data.branch ?? refs.defaultBranch;
    const branchHead = branch ? refs.branches.get(branch) : undefined;
    if (!branch || !branchHead) {
      return reply.code(422).send({ error: branch ? "Branch not found" : "Repository is empty" });
    }

    let deployment: typeof deployments.$inferSelect;
    try {
      deployment = await createDeployment(db, quotas, {
        userId: request.userId,
        repo,
        defaultBranch: refs.defaultBranch ?? branch,
        branch,
        commitSha: body.data.commitSha ?? branchHead,
      });
    } catch (error) {
      if (error instanceof QuotaError) return reply.code(429).send({ error: error.message });
      throw error;
    }

    try {
      await enqueueBuild(queue, deployment.id);
    } catch (error) {
      request.log.error(error);
      const errorReason = "The build could not be queued";
      await db
        .update(deployments)
        .set({ status: "failed", errorReason, finishedAt: new Date() })
        .where(eq(deployments.id, deployment.id));
      return reply.code(503).send({ error: errorReason, id: deployment.id });
    }
    return reply.code(202).send(deployment);
  });

  app.get("/deployments/:id", async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const deployment = params.success ? await views.deployment(request.userId, params.data.id) : null;
    return deployment ?? reply.code(404).send({ error: "Deployment not found" });
  });

  /** Pass the sequence number of the last line as `after` to get the next page. */
  app.get("/deployments/:id/logs", async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const query = logsQuery.safeParse(request.query);
    if (!params.success || !(await ownsDeployment(db, request.userId, params.data.id))) {
      return reply.code(404).send({ error: "Deployment not found" });
    }
    if (!query.success) return reply.code(400).send({ error: z.prettifyError(query.error) });
    return readSavedLines(db, params.data.id, query.data.after);
  });
}
