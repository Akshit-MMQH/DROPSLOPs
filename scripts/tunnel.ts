// pnpm tunnel: writes cloudflared.yml from the settings in .env and connects this machine to Cloudflare.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Addresses, addressKeys, checkLaunch, launchKeys, loadEnv } from "@dropslop/config";
import { SOCKET_PATH } from "@dropslop/shared/dashboard";
import { root } from "./stack.ts";

/** The dashboard, its connections to workspaces and the sites go to three apps on this machine. Everything else is refused. */
export function tunnelConfig(
  { dashboard, sites }: Pick<Addresses, "dashboard" | "sites">,
  options: { tunnelId: string; credentials: string; webPort: number; sitesPort: number; gatewayPort: number },
): string {
  // JSON strings are valid YAML, which matters for the "*" and for Windows paths.
  const text = JSON.stringify;
  return `# Written by \`pnpm tunnel\` from the settings in .env. Changes here are lost.
tunnel: ${text(options.tunnelId)}
credentials-file: ${text(options.credentials)}
ingress:
  - hostname: ${text(dashboard.hostname)}
    path: ${text(`^${SOCKET_PATH}`)}
    service: ${text(`http://127.0.0.1:${options.gatewayPort}`)}
  - hostname: ${text(dashboard.hostname)}
    service: ${text(`http://127.0.0.1:${options.webPort}`)}
  - hostname: ${text(`*.${sites.hostname}`)}
    service: ${text(`http://127.0.0.1:${options.sitesPort}`)}
  - service: http_status:404
`;
}

function main() {
  const env = loadEnv([...addressKeys, ...launchKeys, "TUNNEL_ID", "WORKSPACE_GATEWAY_PORT"]);
  const addresses = checkLaunch(env);
  if (!addresses.isPublic) throw new Error("Set DASHBOARD_URL and SITES_URL in .env first. See README.md, \"Going public\".");
  if (!env.TUNNEL_ID) throw new Error("Set TUNNEL_ID in .env first. `cloudflared tunnel create dropslop` prints it.");
  const credentials = join(homedir(), ".cloudflared", `${env.TUNNEL_ID}.json`);
  if (!existsSync(credentials)) throw new Error(`${credentials} is missing. \`cloudflared tunnel create\` writes it.`);

  const file = join(root, "cloudflared.yml");
  const options = {
    tunnelId: env.TUNNEL_ID,
    credentials,
    webPort: env.WEB_PORT,
    sitesPort: env.SITES_PORT,
    gatewayPort: env.WORKSPACE_GATEWAY_PORT,
  };
  writeFileSync(file, tunnelConfig(addresses, options));
  const run = (args: string[]) => spawnSync("cloudflared", ["tunnel", "--config", file, ...args], { stdio: "inherit" });
  const check = run(["ingress", "validate"]);
  if (check.error) throw new Error("cloudflared is not installed. See README.md, \"Going public\".");
  if (check.status !== 0) throw new Error("cloudflared does not accept cloudflared.yml.");
  process.exitCode = run(["run"]).status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
