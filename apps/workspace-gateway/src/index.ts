import { addressKeys, loadEnv, resolveAddresses } from "@dropslop/config";
import { createGateway } from "./gateway.ts";

// No passwords: this app talks to browsers and to workspaces, so it gets nothing that either of them could be after.
const env = loadEnv([...addressKeys, "API_URL", "WORKSPACE_GATEWAY_PORT", "WORKSPACE_RELAY_PORT", "WORKSPACE_RELAY_TOKEN"]);
const { dashboard, isPublic } = resolveAddresses(env);
const { server, stop } = createGateway({
  dashboard,
  isPublic,
  port: env.WORKSPACE_GATEWAY_PORT,
  apiUrl: env.API_URL,
  relay: { url: `ws://127.0.0.1:${env.WORKSPACE_RELAY_PORT}`, token: env.WORKSPACE_RELAY_TOKEN },
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
server.listen(env.WORKSPACE_GATEWAY_PORT, "127.0.0.1", () => {
  console.log(`workspace gateway listening on http://127.0.0.1:${env.WORKSPACE_GATEWAY_PORT}`);
});
