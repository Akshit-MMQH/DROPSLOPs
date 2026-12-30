import assert from "node:assert/strict";
import { test } from "node:test";
import { addressKeys, checkLaunch, launchKeys, loadEnv, resolveAddresses } from "./index.ts";

const local = {
  WEB_PORT: "3000",
  SITES_PORT: "4002",
  DATABASE_URL: "postgres://dropslop:dropslop@127.0.0.1:5432/dropslop",
  REDIS_URL: "redis://127.0.0.1:6379",
  S3_SECRET_KEY: "dropslop-local",
};
const live = {
  ...local,
  DASHBOARD_URL: "https://dash.example.com",
  SITES_URL: "https://example.net",
  GITHUB_CLIENT_ID: "Iv1.abc",
  GITHUB_CLIENT_SECRET: "s".repeat(40),
  ALLOWED_GITHUB_USERS: "Octocat, id:123",
  DATABASE_URL: `postgres://dropslop:${"p".repeat(32)}@127.0.0.1:5432/dropslop`,
  REDIS_URL: `redis://:${"r".repeat(32)}@127.0.0.1:6379`,
  S3_SECRET_KEY: "s".repeat(32),
};
const launch = (source: Record<string, string>) => checkLaunch(loadEnv(launchKeys, source));

test("works locally without any launch settings", () => {
  const { dashboard, sites, isPublic } = launch({ ...local, GITHUB_CLIENT_ID: "", DASHBOARD_URL: "" });
  assert.deepEqual([dashboard.href, sites.href, isPublic], ["http://127.0.0.1:3000/", "http://localhost:4002/", false]);
});

test("accepts a complete public setup", () => {
  assert.equal(launch(live).isPublic, true);
  assert.deepEqual(loadEnv(["ALLOWED_GITHUB_USERS"], live).ALLOWED_GITHUB_USERS, ["octocat", "id:123"]);
});

test("refuses a public setup that is not safe", () => {
  const cases: [Partial<typeof live>, RegExp][] = [
    [{ SITES_URL: "https://sites.example.com" }, /another domain than DASHBOARD_URL, but both are on example\.com/],
    [{ DASHBOARD_URL: "https://a.co.uk", SITES_URL: "https://b.a.co.uk" }, /both are on a\.co\.uk/],
    [{ DASHBOARD_URL: "http://dash.example.com" }, /DASHBOARD_URL must start with https/],
    [{ SITES_URL: "" }, /SITES_URL must be set too/],
    [{ DASHBOARD_URL: "" }, /DASHBOARD_URL must be set too/],
    [{ DASHBOARD_URL: "https://203.0.113.7" }, /needs a domain name/],
    [{ DASHBOARD_URL: "https://dash.example.com/path" }, /must not have a path/],
    [{ GITHUB_CLIENT_ID: "", GITHUB_CLIENT_SECRET: "" }, /needs GitHub sign-in/],
    [{ GITHUB_CLIENT_SECRET: "" }, /must be set together/],
    [{ ALLOWED_GITHUB_USERS: "" }, /nobody could sign in/],
    [{ ALLOWED_GITHUB_USERS: "*" }, /must be GitHub user names/],
    [{ DATABASE_URL: local.DATABASE_URL }, /DATABASE_URL needs a random password/],
    [{ REDIS_URL: local.REDIS_URL }, /REDIS_URL needs a random password/],
    [{ S3_SECRET_KEY: "change-me-storage" }, /S3_SECRET_KEY needs a random password/],
  ];
  for (const [change, message] of cases) assert.throws(() => launch({ ...live, ...change }), message);
});

test("keeps secrets out of process.env, which child processes inherit", () => {
  const before = JSON.stringify(process.env);
  loadEnv(addressKeys);
  assert.equal(JSON.stringify(process.env), before);
  assert.ok(resolveAddresses(loadEnv(addressKeys, local)));
});
