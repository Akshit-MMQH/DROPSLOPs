import { randomBytes } from "node:crypto";
import { type Db, deployments, projects, users } from "@dropslop/db";
import {
  type BuildJob,
  enqueueBuild,
  fetchRefs,
  type GitHubRepo,
  parseGitHubUrl,
  readSavedLines,
} from "@dropslop/services";
import type { Queue } from "bullmq";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sequence } from "./log-events.ts";
import type { createViews } from "./views.ts";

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

// There is no sign-in yet, so every project belongs to this user.
const LOCAL_USER_EMAIL = "local@dropslop.invalid";

async function findOrCreateProject(db: Db, repo: GitHubRepo, defaultBranch: string) {
  await db.insert(users).values({ email: LOCAL_USER_EMAIL }).onConflictDoNothing();
  const [user] = await db.select().from(users).where(eq(users.email, LOCAL_USER_EMAIL));
  if (!user) throw new Error("The local user is missing");

  const [existing] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.ownerId, user.id), eq(projects.repoUrl, repo.url)))
    .orderBy(asc(projects.createdAt))
    .limit(1);
  if (existing) return existing;

  // The suffix keeps slugs unique when two owners have a repository with the same name.
  const base = repo.name.replace(/[^a-z0-9]+/g, "-").slice(0, 50).replace(/^-+|-+$/g, "") || "site";
  const [created] = await db
    .insert(projects)
    .values({
      ownerId: user.id,
      name: repo.name,
      slug: `${base}-${randomBytes(4).toString("hex")}`,
      repoUrl: repo.url,
      productionBranch: defaultBranch,
    })
    .returning();
  if (!created) throw new Error("The project was not created");
  return created;
}

export function deploymentRoutes(
  app: FastifyInstance,
  db: Db,
  queue: Queue<BuildJob>,
  views: ReturnType<typeof createViews>,
) {
  app.get("/projects", () => views.projects());

  app.get("/projects/:slug", async (request, reply) => {
    const { slug } = request.params as { slug: string };
    return (await views.project(slug)) ?? reply.code(404).send({ error: "Project not found" });
  });

  app.post("/deployments", async (request, reply) => {
    const body = createBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: z.prettifyError(body.error) });

    const repo = parseGitHubUrl(body.data.repoUrl);
    if (!repo) {
      return reply.code(400).send({ error: "The repository URL must look like https://github.com/owner/repo" });
    }

    let refs: Awaited<ReturnType<typeof fetchRefs>>;
    try {
      refs = await fetchRefs(repo);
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

    const project = await findOrCreateProject(db, repo, refs.defaultBranch ?? branch);
    const [deployment] = await db
      .insert(deployments)
      .values({ projectId: project.id, branch, commitSha: body.data.commitSha ?? branchHead })
      .returning();
    if (!deployment) throw new Error("The deployment was not created");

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
    const deployment = params.success ? await views.deployment(params.data.id) : null;
    return deployment ?? reply.code(404).send({ error: "Deployment not found" });
  });

  /** Pass the sequence number of the last line as `after` to get the next page. */
  app.get("/deployments/:id/logs", async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const query = logsQuery.safeParse(request.query);
    if (!params.success) return reply.code(404).send({ error: "Deployment not found" });
    if (!query.success) return reply.code(400).send({ error: z.prettifyError(query.error) });
    return readSavedLines(db, params.data.id, query.data.after);
  });
}
