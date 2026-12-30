import { type Db, environmentVariables, projects } from "@dropslop/db";
import { type Vault, variableContext } from "@dropslop/services";
import { and, count, eq, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

const MAX_VARIABLES = 100;
const MAX_VALUE_LENGTH = 32_768;

/** The build container needs its own values for these. */
const RESERVED = new Set([
  "PATH",
  "HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "YARN_HTTP_PROXY",
  "YARN_HTTPS_PROXY",
  "COREPACK_HOME",
  "NODE_USE_ENV_PROXY",
]);

const nameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const bodySchema = z.strictObject({ value: z.string().min(1).max(MAX_VALUE_LENGTH) });

/** Saves and deletes variables. There is no way to read a value: the API only ever encrypts. */
export function variableRoutes(app: FastifyInstance, db: Db, vault: Vault) {
  const path = "/projects/:slug/variables/:name";

  async function findProject(request: FastifyRequest) {
    const { slug } = request.params as { slug: string };
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug));
    return project;
  }
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "Project not found" });

  app.put(path, async (request, reply) => {
    const name = nameSchema.safeParse((request.params as { name: string }).name);
    if (!name.success) {
      return reply.code(400).send({
        error: "Names can have letters, digits and underscores, and cannot start with a digit",
      });
    }
    if (RESERVED.has(name.data.toUpperCase())) {
      return reply.code(400).send({ error: `${name.data} is set by the build itself. Use another name.` });
    }
    // Not prettifyError: a message about the value should not be able to repeat it.
    const body = bodySchema.safeParse(request.body);
    if (!body.success || body.data.value.includes("\0")) {
      return reply.code(400).send({ error: `A value needs 1 to ${MAX_VALUE_LENGTH} characters` });
    }
    const project = await findProject(request);
    if (!project) return notFound(reply);

    const [others] = await db
      .select({ count: count() })
      .from(environmentVariables)
      .where(and(eq(environmentVariables.projectId, project.id), ne(environmentVariables.name, name.data)));
    if ((others?.count ?? 0) >= MAX_VARIABLES) {
      return reply.code(400).send({ error: `A project can have at most ${MAX_VARIABLES} variables` });
    }

    const encryptedValue = vault.encrypt(body.data.value, variableContext(project.id, name.data));
    await db
      .insert(environmentVariables)
      .values({ projectId: project.id, name: name.data, encryptedValue })
      .onConflictDoUpdate({
        target: [environmentVariables.projectId, environmentVariables.name],
        set: { encryptedValue, updatedAt: new Date() },
      });
    return reply.code(204).send();
  });

  app.delete(path, async (request, reply) => {
    const project = await findProject(request);
    if (!project) return notFound(reply);
    const { name } = request.params as { name: string };
    await db
      .delete(environmentVariables)
      .where(and(eq(environmentVariables.projectId, project.id), eq(environmentVariables.name, name)));
    return reply.code(204).send();
  });
}
