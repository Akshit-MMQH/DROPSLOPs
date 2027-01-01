import { once } from "node:events";
import { createServer } from "node:http";
import { loadEnv } from "@dropslop/config";
import { BUILDER_IMAGE, docker } from "@dropslop/containers";
import { createDb } from "@dropslop/db";
import { createRedis, runChecks, WORKSPACE_CHANNEL } from "@dropslop/services";
import { WorkspaceManager } from "./manager.ts";

// No storage keys and no ENCRYPTION_KEY, because a workspace needs neither.
const env = loadEnv([
  "WORKSPACE_MANAGER_PORT",
  "DATABASE_URL",
  "REDIS_URL",
  "WORKSPACE_CPUS",
  "WORKSPACE_MEMORY_MB",
  "WORKSPACE_DISK_MB",
  "WORKSPACE_MAX_HOURS",
  "BUILD_RUNTIME",
]);
const db = createDb(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);

const manager = new WorkspaceManager({
  db,
  limits: {
    cpus: env.WORKSPACE_CPUS,
    memoryMb: env.WORKSPACE_MEMORY_MB,
    diskMb: env.WORKSPACE_DISK_MB,
    maxHours: env.WORKSPACE_MAX_HOURS,
    runtime: env.BUILD_RUNTIME,
  },
  // Only one manager can hold the port, so no running manager on this machine shares this id.
  managerId: String(env.WORKSPACE_MANAGER_PORT),
  proxy: "dropslop-workspace-proxy",
});

const server = createServer(async (request, response) => {
  if (request.url !== "/health") {
    response.writeHead(404).end();
    return;
  }
  const report = await runChecks("workspace-manager", {
    // Reads a real table, so a missing migration also fails the check.
    postgres: () => db.execute("select 1 from workspaces limit 1"),
    redis: () => redis.ping(),
    docker: (signal) => docker(["image", "inspect", "--format={{.Id}}", BUILDER_IMAGE], signal),
  });
  response
    .writeHead(report.status === "ok" ? 200 : 503, { "content-type": "application/json" })
    .end(JSON.stringify(report));
});
// Take the port before touching anything: if another manager is running, this one stops here.
server.listen(env.WORKSPACE_MANAGER_PORT, "127.0.0.1");
await once(server, "listening");

await manager.start();

// A connection that listens cannot do anything else, so this one is separate.
const messages = createRedis(env.REDIS_URL);
messages.on("message", (_channel, id) => {
  // Anything that is missed here is found by the next comparison.
  manager.changed(id).catch((error: Error) => console.error(`workspace ${id}:`, error.message));
});
await messages.subscribe(WORKSPACE_CHANNEL);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    messages.disconnect();
    await manager.stop();
    server.close();
    redis.disconnect();
    await db.$client.end();
    process.exit(0);
  });
}
console.log(`workspace manager listening on http://127.0.0.1:${env.WORKSPACE_MANAGER_PORT}`);
