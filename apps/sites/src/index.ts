import { loadEnv } from "@dropslop/config";
import { connectServices, createSiteServer, serviceKeys } from "@dropslop/services";

const env = loadEnv(["SITES_PORT", ...serviceKeys]);
const services = connectServices(env);
const server = createSiteServer({
  db: services.db,
  storage: services.storage,
  bucket: env.S3_BUCKET,
  health: () => services.health("sites"),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    server.close();
    server.closeAllConnections();
    await services.close();
    process.exit(0);
  });
}
server.listen(env.SITES_PORT, "127.0.0.1", () => {
  console.log(`sites listening on http://127.0.0.1:${env.SITES_PORT}`);
});
