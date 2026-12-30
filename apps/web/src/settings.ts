/** Set by next.config.ts when the server starts. */
export function readSettings() {
  const { DASHBOARD_URL, SITES_URL, IS_PUBLIC, GITHUB_CLIENT_ID } = process.env;
  if (!DASHBOARD_URL || !SITES_URL) throw new Error("The settings are missing. Start the app with `pnpm dev` or `pnpm start`.");
  return {
    dashboard: new URL(DASHBOARD_URL),
    sites: new URL(SITES_URL),
    /** Whether other people can reach this installation, through Cloudflare. */
    isPublic: IS_PUBLIC === "true",
    /** Null when nobody has to sign in, because only this computer can reach the dashboard. */
    githubClientId: GITHUB_CLIENT_ID || null,
  };
}

export type Settings = ReturnType<typeof readSettings>;
