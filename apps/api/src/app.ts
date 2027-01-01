import type { Addresses } from "@dropslop/config";
import type { Db } from "@dropslop/db";
import { type BuildJob, fetchRefs, type HealthReport, RateLimiter, type Vault } from "@dropslop/services";
import type { Queue } from "bullmq";
import Fastify, { type FastifyError } from "fastify";
import type { Redis } from "ioredis";
import { authentication, type SignIn } from "./auth.ts";
import { deploymentRoutes } from "./deployments.ts";
import { logEventRoutes } from "./log-events.ts";
import { projectRoutes } from "./projects.ts";
import type { Quotas } from "./quotas.ts";
import { variableRoutes } from "./variables.ts";
import { createViews } from "./views.ts";
import { type WorkspaceQuotas, workspaceRoutes } from "./workspaces.ts";

export interface ApiOptions {
  db: Db;
  redis: Redis;
  queue: Queue<BuildJob>;
  vault: Vault;
  addresses: Addresses;
  /** Null when only this computer can reach the dashboard. Everything then belongs to one local user. */
  signIn: SignIn | null;
  quotas: Quotas;
  workspaceQuotas: WorkspaceQuotas;
  health: () => Promise<HealthReport>;
  limits?: Partial<typeof LIMITS>;
  /** Only tests replace this. */
  fetchRefs?: typeof fetchRefs;
}

/** For each user. The numbers per minute also allow as many at once. */
const LIMITS = {
  requestsPerMinute: 600,
  deploymentsPerMinute: 10,
  workspaceStartsPerMinute: 10,
  signInsPerMinute: 10,
  logStreams: 10,
  allLogStreams: 200,
};
export type Limits = typeof LIMITS;

export function createApp(options: ApiOptions) {
  const { db, redis, queue, vault, addresses, quotas } = options;
  const limits = { ...LIMITS, ...options.limits };
  const views = createViews(db, addresses.sites);
  // Log streams stay open for as long as a build runs, so shutting down has to cut them off.
  const app = Fastify({ logger: { level: "warn" }, forceCloseConnections: true, bodyLimit: 300_000 });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: error.message });
    // Database errors repeat the query and its values, so they are only logged.
    request.log.error(error);
    return reply.code(status).send({ error: "Something went wrong on our side. Try again." });
  });

  authentication(app, { db, signIn: options.signIn, limits });
  app.get("/health", { config: { public: true } }, async (_request, reply) => {
    const report = await options.health();
    return reply.code(report.status === "ok" ? 200 : 503).send(report);
  });
  projectRoutes(app, { db, views, quotas });
  deploymentRoutes(app, {
    db,
    queue,
    views,
    quotas,
    rate: new RateLimiter(limits.deploymentsPerMinute, 60),
    fetchRefs: options.fetchRefs ?? fetchRefs,
  });
  workspaceRoutes(app, {
    db,
    redis,
    quotas: options.workspaceQuotas,
    rate: new RateLimiter(limits.workspaceStartsPerMinute, 60),
    fetchRefs: options.fetchRefs ?? fetchRefs,
  });
  logEventRoutes(app, { db, redis, limits });
  variableRoutes(app, db, vault);
  return app;
}
