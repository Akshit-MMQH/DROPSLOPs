import { type Db, deployments, projects, workspaces } from "@dropslop/db";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { ACTIVE, lockUser, type Quotas, readUsage } from "./quotas.ts";
import type { Usage, Views } from "./views.ts";

export function projectRoutes(app: FastifyInstance, { db, views, quotas }: { db: Db; views: Views; quotas: Quotas }) {
  app.get("/projects", (request) => views.projects(request.userId));

  app.get("/usage", async (request): Promise<Usage> => ({ used: await readUsage(db, request.userId), quotas }));

  app.get("/projects/:slug", async (request, reply) => {
    const { slug } = request.params as { slug: string };
    return (await views.project(request.userId, slug)) ?? reply.code(404).send({ error: "Project not found" });
  });

  /** Takes the site offline right away. The storage cleanup removes its files. */
  app.delete("/projects/:slug", async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const result = await db.transaction(async (tx) => {
      await lockUser(tx, request.userId);
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.ownerId, request.userId), eq(projects.slug, slug)));
      if (!project) return "missing";
      const active = await tx
        .select({ id: deployments.id })
        .from(deployments)
        .where(and(eq(deployments.projectId, project.id), inArray(deployments.status, [...ACTIVE])))
        .limit(1);
      if (active.length > 0) return "active";
      const left = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(and(eq(workspaces.projectId, project.id), ne(workspaces.status, "deleted")))
        .limit(1);
      if (left.length > 0) return "workspaces";
      await tx.delete(projects).where(eq(projects.id, project.id));
      return "deleted";
    });
    if (result === "missing") return reply.code(404).send({ error: "Project not found" });
    if (result === "workspaces") {
      return reply.code(409).send({ error: "It has development workspaces, which may hold unsaved work. Delete them first." });
    }
    if (result === "active") return reply.code(409).send({ error: "Wait until its build is done, then try again" });
    return reply.code(204).send();
  });
}
