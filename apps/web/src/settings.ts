import { gatewayOrigins } from "@dropslop/shared/dashboard";

/** Set by next.config.ts when the server starts. */
export function readSettings() {
  const { DASHBOARD_URL, SITES_URL, IS_PUBLIC, GITHUB_CLIENT_ID, WORKSPACE_GATEWAY_PORT } = process.env;
  if (!DASHBOARD_URL || !SITES_URL) throw new Error("The settings are missing. Start the app with `pnpm dev` or `pnpm start`.");
  /** `isPublic`: whether other people can reach this installation, through Cloudflare. */
  const site = { dashboard: new URL(DASHBOARD_URL), isPublic: IS_PUBLIC === "true" };
  return {
    ...site,
    sites: new URL(SITES_URL),
    /** Where pages connect to for workspaces. */
    gateway: gatewayOrigins(site, Number(WORKSPACE_GATEWAY_PORT)),
    /** Null when nobody has to sign in, because only this computer can reach the dashboard. */
    githubClientId: GITHUB_CLIENT_ID || null,
  };
}

export type Settings = ReturnType<typeof readSettings>;
