import { once } from "node:events";
import { createServer } from "node:http";
import { loadEnv } from "@dropslop/config";
import { deployments } from "@dropslop/db";
import {
  BUILD_QUEUE,
  type BuildJob,
  connectServices,
  createBuildQueue,
  createVault,
  enqueueBuild,
  serviceKeys,
} from "@dropslop/services";
import { Worker } from "bullmq";
import { eq } from "drizzle-orm";
import { BUILDER_IMAGE, docker } from "./container.ts";
import { type PipelineContext, recover, runDeployment } from "./pipeline.ts";

const env = loadEnv([
  "WORKER_PORT",
  "SITES_PORT",
  "BUILD_TIMEOUT_SECONDS",
  "BUILD_CPUS",
  "BUILD_MEMORY_MB",
  "BUILD_DISK_MB",
  "MAX_OUTPUT_MB",
  "MAX_CACHE_MB",
  "ENCRYPTION_KEY",
  ...serviceKeys,
]);
const services = connectServices(env);
const shutdown = new AbortController();

const context: PipelineContext = {
  db: services.db,
  redis: services.redis,
  storage: { client: services.storage, bucket: env.S3_BUCKET },
  limits: {
    timeoutSeconds: env.BUILD_TIMEOUT_SECONDS,
    cpus: env.BUILD_CPUS,
    memoryMb: env.BUILD_MEMORY_MB,
    diskMb: env.BUILD_DISK_MB,
    outputMb: env.MAX_OUTPUT_MB,
    cacheMb: env.MAX_CACHE_MB,
  },
  vault: createVault(env.ENCRYPTION_KEY),
  sitesPort: env.SITES_PORT,
  // Build containers never receive these. This is a second line of defence.
  secrets: [env.DATABASE_URL, env.S3_SECRET_KEY, env.ENCRYPTION_KEY],
  // Only one worker can hold the port, so no running worker on this machine shares this id.
  workerId: String(env.WORKER_PORT),
  shutdown: shutdown.signal,
};

const server = createServer(async (request, response) => {
  if (request.url !== "/health") {
    response.writeHead(404).end();
    return;
  }
  const report = await services.health("worker", {
    docker: (signal) => docker(["image", "inspect", "--format={{.Id}}", BUILDER_IMAGE], signal),
  });
  response
    .writeHead(report.status === "ok" ? 200 : 503, { "content-type": "application/json" })
    .end(JSON.stringify(report));
});
// Take the port before cleaning up: if another worker is running, this one stops here.
server.listen(env.WORKER_PORT, "127.0.0.1");
await once(server, "listening");

await recover(context);

// Builds that were saved but never reached the queue, for example because Redis lost its data.
const queue = createBuildQueue(env.REDIS_URL);
await queue.waitUntilReady();
const waiting = await services.db
  .select({ id: deployments.id })
  .from(deployments)
  .where(eq(deployments.status, "queued"))
  .orderBy(deployments.createdAt);
for (const { id } of waiting) await enqueueBuild(queue, id);
await queue.close();

// One build at a time, because build containers share a network and could reach each other.
const worker = new Worker<BuildJob>(
  BUILD_QUEUE,
  (job) => runDeployment(context, job.data.deploymentId),
  { connection: { url: env.REDIS_URL }, concurrency: 1 },
);
worker.on("error", (error) => console.error("build worker:", error.message));
worker.on("failed", (job, error) => console.error(`job ${job?.id} failed:`, error));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    shutdown.abort();
    await worker.close(); // Waits for the current build to clean up
    server.close();
    await services.close();
    process.exit(0);
  });
}
console.log(`worker listening on http://127.0.0.1:${env.WORKER_PORT}`);
