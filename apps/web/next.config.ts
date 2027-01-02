import { addressKeys, loadEnv, resolveAddresses } from "@dropslop/config";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from "next/constants";

export default function config(phase: string): NextConfig {
  // Validates the environment when the server starts. Builds and type checks do not need it.
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    const env = loadEnv([...addressKeys, "API_URL", "GITHUB_CLIENT_ID", "WORKSPACE_GATEWAY_PORT"]);
    const { dashboard, sites, isPublic } = resolveAddresses(env);
    // For src/settings.ts. Only these: this app has no use for passwords and keys, so it does not get them.
    Object.assign(process.env, {
      API_URL: env.API_URL,
      DASHBOARD_URL: dashboard.origin,
      SITES_URL: sites.origin,
      IS_PUBLIC: String(isPublic),
      GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID ?? "",
      WORKSPACE_GATEWAY_PORT: String(env.WORKSPACE_GATEWAY_PORT),
    });
  }
  return {
    // Stops `next dev` from writing an AGENTS.md into the app.
    agentRules: false,
    experimental: { agentUpgrade: false },
    poweredByHeader: false,
    // src/proxy.ts adds the ones that depend on the request or the setup.
    headers: async () => [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ],
  };
}
