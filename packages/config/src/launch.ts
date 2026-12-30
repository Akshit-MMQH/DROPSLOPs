import { getDomain } from "tldts";
import type { Env } from "./index.ts";

export const addressKeys = ["WEB_PORT", "SITES_PORT", "DASHBOARD_URL", "SITES_URL"] as const satisfies (keyof Env)[];

export interface Addresses {
  dashboard: URL;
  /** Each site gets a name in front of this host. */
  sites: URL;
  /** Whether other people can reach this installation. If so, requests come through Cloudflare. */
  isPublic: boolean;
}

const isLoopback = ({ hostname }: URL) => /^(127(\.\d+){3}|\[::1\]|(.+\.)?localhost)$/.test(hostname);

/** Where the dashboard and the sites are. Throws if a public setup would not keep them apart. */
export function resolveAddresses(env: Pick<Env, (typeof addressKeys)[number]>): Addresses {
  const dashboard = new URL(env.DASHBOARD_URL ?? `http://127.0.0.1:${env.WEB_PORT}`);
  const sites = new URL(env.SITES_URL ?? `http://localhost:${env.SITES_PORT}`);
  const isPublic = !isLoopback(dashboard) || !isLoopback(sites);
  if (!isPublic) return { dashboard, sites, isPublic };

  const problems: string[] = [];
  for (const [name, url] of [["DASHBOARD_URL", dashboard], ["SITES_URL", sites]] as const) {
    if (isLoopback(url)) problems.push(`${name} must be set too, because the other address is public`);
    else if (url.protocol !== "https:") problems.push(`${name} must start with https://`);
    // Private suffixes count, because browsers keep those apart as well.
    else if (!getDomain(url.hostname, { allowPrivateDomains: true })) problems.push(`${name} needs a domain name`);
  }
  const [a, b] = [dashboard, sites].map((url) => getDomain(url.hostname, { allowPrivateDomains: true }));
  if (a && a === b) {
    // On a shared domain, a deployed site could set cookies for the dashboard and count as the same site.
    problems.push(`SITES_URL must be on another domain than DASHBOARD_URL, but both are on ${a}`);
  }
  if (problems.length > 0) throw launchError(problems);
  return { dashboard, sites, isPublic };
}

export const launchKeys = [
  ...addressKeys,
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "ALLOWED_GITHUB_USERS",
  "DATABASE_URL",
  "REDIS_URL",
  "S3_SECRET_KEY",
] as const satisfies (keyof Env)[];

/** Refuses to start an installation that others could reach without signing in, or with known passwords. */
export function checkLaunch(env: Pick<Env, (typeof launchKeys)[number]>): Addresses {
  const addresses = resolveAddresses(env);
  const problems: string[] = [];
  if (!env.GITHUB_CLIENT_ID !== !env.GITHUB_CLIENT_SECRET) {
    problems.push("GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set together");
  }
  if (env.GITHUB_CLIENT_ID && !env.ALLOWED_GITHUB_USERS?.length) {
    problems.push("ALLOWED_GITHUB_USERS is empty, so nobody could sign in");
  }
  if (addresses.isPublic) {
    if (!env.GITHUB_CLIENT_ID) problems.push("A public dashboard needs GitHub sign-in: set GITHUB_CLIENT_ID");
    const passwords = {
      DATABASE_URL: decodeURIComponent(new URL(env.DATABASE_URL).password),
      REDIS_URL: decodeURIComponent(new URL(env.REDIS_URL).password),
      S3_SECRET_KEY: env.S3_SECRET_KEY,
    };
    for (const [name, password] of Object.entries(passwords)) {
      if (password.length < 16 || password.startsWith("change-me")) {
        problems.push(`${name} needs a random password of at least 16 characters`);
      }
    }
  }
  if (problems.length > 0) throw launchError(problems);
  return addresses;
}

const launchError = (problems: string[]) =>
  new Error(`This setup is not safe to start:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\nSee README.md, "Going public".`);
