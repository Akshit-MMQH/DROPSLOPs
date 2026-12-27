import { loadEnv } from "@dropslop/config";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from "next/constants";

export default function config(phase: string): NextConfig {
  // Validates the environment when the server starts, and loads the root .env.
  // Builds and type checks do not need it.
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    loadEnv(["API_URL"]);
  }
  // Stops `next dev` from writing an AGENTS.md into the app.
  return { agentRules: false, experimental: { agentUpgrade: false } };
}
