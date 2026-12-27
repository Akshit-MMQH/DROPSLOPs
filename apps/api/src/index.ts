import { loadEnv } from "@dropslop/config";
import { connectServices, createBuildQueue, serviceKeys } from "@dropslop/services";
import Fastify from "fastify";
import { deploymentRoutes } from "./deployments.ts";

const env = loadEnv(["API_PORT", ...serviceKeys]);
const services = connectServices(env);
const queue = createBuildQueue(env.REDIS_URL);
const app = Fastify({ logger: { level: "warn" } });

app.get("/health", async (_request, reply) => {
  const report = await services.health("api");
  return reply.code(report.status === "ok" ? 200 : 503).send(report);
});

deploymentRoutes(app, services.db, queue);

app.addHook("onClose", async () => {
  await queue.close();
  await services.close();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}

await app.listen({ host: "127.0.0.1", port: env.API_PORT });
console.log(`api listening on http://127.0.0.1:${env.API_PORT}`);
