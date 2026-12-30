import { addressKeys, loadEnv, resolveAddresses } from "@dropslop/config";
import { connectServices, createSiteServer, SITE_STORAGE_SOCKETS, serviceKeys } from "@dropslop/services";

const env = loadEnv([...addressKeys, ...serviceKeys]);
const { sites, isPublic } = resolveAddresses(env);
const services = connectServices(env, { storageSockets: SITE_STORAGE_SOCKETS });
const server = createSiteServer({
  db: services.db,
  storage: services.storage,
  bucket: env.S3_BUCKET,
  host: sites.hostname,
  isPublic,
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
