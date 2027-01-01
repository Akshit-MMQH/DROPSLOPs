import { checkLaunch, launchKeys, loadEnv } from "@dropslop/config";
import { connectServices, createBuildQueue, createVault, serviceKeys } from "@dropslop/services";
import { createApp } from "./app.ts";
import { quotaKeys, readQuotas } from "./quotas.ts";
import { readWorkspaceQuotas, workspaceKeys } from "./workspaces.ts";

const env = loadEnv(["API_PORT", "ENCRYPTION_KEY", ...launchKeys, ...quotaKeys, ...workspaceKeys, ...serviceKeys]);
const addresses = checkLaunch(env);
const services = connectServices(env);
const queue = createBuildQueue(env.REDIS_URL);

const app = createApp({
  db: services.db,
  redis: services.redis,
  queue,
  vault: createVault(env.ENCRYPTION_KEY),
  addresses,
  signIn:
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET, allowed: env.ALLOWED_GITHUB_USERS ?? [] }
      : null,
  quotas: readQuotas(env),
  workspaceQuotas: readWorkspaceQuotas(env),
  health: () => services.health("api"),
});

app.addHook("onClose", async () => {
  await queue.close();
  await services.close();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}

await app.listen({ host: "127.0.0.1", port: env.API_PORT });
console.log(`api listening on http://127.0.0.1:${env.API_PORT}`);
