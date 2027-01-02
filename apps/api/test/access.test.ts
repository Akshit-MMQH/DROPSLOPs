import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { loadEnv } from "@dropslop/config";
import { type Db, deployments, environmentVariables, projects, sessions, users, workspaces } from "@dropslop/db";
import { createRedis } from "@dropslop/services";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestApp, createTestDb, sha } from "./helpers.ts";

const allowed = ["alice", "bob", "id:77"];
const accounts: Record<string, { id: number; login: string }> = {
  alice: { id: 1, login: "Alice" },
  bob: { id: 2, login: "bob" },
  mallory: { id: 3, login: "mallory" },
  "new-alice": { id: 4, login: "alice" },
  "renamed-alice": { id: 1, login: "alice-two" },
  numbered: { id: 77, login: "whatever" },
};
const exchanges: Record<string, unknown>[] = [];
const github = createServer(async (request: IncomingMessage, response) => {
  response.setHeader("content-type", "application/json");
  if (request.url === "/user") {
    const account = accounts[request.headers.authorization?.replace("Bearer token-", "") ?? ""];
    return response.writeHead(account ? 200 : 401).end(JSON.stringify(account ?? {}));
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  const exchange = JSON.parse(body);
  exchanges.push(exchange);
  // GitHub answers a wrong code with status 200 and an error
  response.end(JSON.stringify(exchange.code in accounts ? { access_token: `token-${exchange.code}` } : { error: "bad_verification_code" }));
});

const redis = createRedis(loadEnv(["REDIS_URL"]).REDIS_URL);
let db: Db;
let app: FastifyInstance;
const verifier = "v".repeat(43);
const signIn = (code: string, client: string = crypto.randomUUID()) =>
  app.inject({
    method: "POST",
    url: "/sessions",
    payload: { code, verifier, redirectUri: "https://dash.example.com/login/callback", client },
  });
const as = (token: string) => ({ authorization: `Bearer ${token}` });
let alice: string;
let bob: string;
let project: typeof projects.$inferSelect;
let deployment: typeof deployments.$inferSelect;
let workspace: typeof workspaces.$inferSelect;

before(async () => {
  github.listen(0, "127.0.0.1");
  await once(github, "listening");
  const address = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  db = await createTestDb("dropslop_test_access");
  app = createTestApp(db, {
    redis,
    signIn: { clientId: "client", clientSecret: "secret", allowed, github: { web: address, api: address } },
  });
  alice = (await signIn("alice")).json().token;
  bob = (await signIn("bob")).json().token;
  const [owner] = await db.select().from(users).where(eq(users.githubLogin, "alice"));
  [project] = (await db
    .insert(projects)
    .values({ ownerId: owner!.id, name: "hers", slug: "hers", repoUrl: "x" })
    .returning()) as [typeof project];
  [deployment] = (await db
    .insert(deployments)
    .values({ projectId: project.id, commitSha: sha, branch: "main", status: "ready" })
    .returning()) as [typeof deployment];
  [workspace] = (await db
    .insert(workspaces)
    .values({ ownerId: owner!.id, projectId: project.id, repoUrl: "x", branch: "main", status: "running" })
    .returning()) as [typeof workspace];
  await db.insert(environmentVariables).values({ projectId: project.id, name: "TOKEN", encryptedValue: "x" });
});
after(async () => {
  await app.close();
  github.close();
  redis.disconnect();
  await db.$client.end();
});

const routes = () =>
  [
    ["GET", "/projects/hers", 200],
    ["GET", `/deployments/${deployment.id}`, 200],
    ["GET", `/deployments/${deployment.id}/logs`, 200],
    ["GET", `/deployments/${deployment.id}/logs/stream`, 200],
    ["PUT", "/projects/hers/variables/NEW", 204],
    ["DELETE", "/projects/hers/variables/NEW", 204],
    ["GET", `/workspaces/${workspace.id}`, 200],
    ["POST", `/workspaces/${workspace.id}/stop`, 200],
    ["POST", `/workspaces/${workspace.id}/wake`, 202],
    ["DELETE", `/workspaces/${workspace.id}`, 204],
  ] as const;

const call = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, headers: Record<string, string>) =>
  app.inject({ method, url, headers, ...(method === "PUT" && { payload: { value: "a value" } }) });

test("answers nobody who has not signed in", async () => {
  const everything = [...routes(), ["GET", "/projects", 0], ["GET", "/workspaces", 0], ["GET", "/usage", 0], ["GET", "/me", 0], ["DELETE", "/projects/hers", 0]] as const;
  for (const [method, url] of everything) {
    for (const headers of [{}, as("x".repeat(43)), as(""), { authorization: "Basic abc" }]) {
      assert.equal((await call(method, url, headers)).statusCode, 401, `${method} ${url}`);
    }
  }
  for (const [url, payload] of [["/deployments", { repoUrl: "https://github.com/a/b" }], ["/workspaces", { project: "hers" }]] as const) {
    assert.equal((await app.inject({ method: "POST", url, payload })).statusCode, 401, url);
  }
  assert.equal((await app.inject("/health")).statusCode, 200);
});

test("shows other users nothing, on every route", async () => {
  for (const [method, url] of [...routes(), ["DELETE", "/projects/hers", 0]] as const) {
    const answer = await call(method, url, as(bob));
    assert.equal(answer.statusCode, 404, `${method} ${url}`);
    assert.ok(!answer.body.includes(project.id));
  }
  assert.deepEqual((await call("GET", "/projects", as(bob))).json(), []);
  assert.deepEqual((await call("GET", "/workspaces", as(bob))).json(), []);
  const create = await app.inject({ method: "POST", url: "/workspaces", headers: as(bob), payload: { project: "hers" } });
  assert.equal(create.statusCode, 404, "a workspace for someone else's project");
  assert.equal((await db.select().from(workspaces))[0]!.status, "running");
  assert.equal((await call("GET", "/usage", as(bob))).json().used.projects, 0);
  assert.equal((await db.select().from(environmentVariables)).length, 1, "nothing was changed");

  // The same requests work for the owner. This proves that the ones above failed for the right reason.
  const stream = await app.inject({ url: `/deployments/${deployment.id}/logs/stream`, headers: as(alice) });
  assert.match(stream.body, /event: end/);
  for (const [method, url, status] of routes()) {
    if (!url.endsWith("stream")) assert.equal((await call(method, url, as(alice))).statusCode, status, `${method} ${url}`);
  }
  assert.equal((await call("GET", "/projects", as(alice))).json()[0].slug, "hers");
});

test("gives the same repository to two users as two projects", async () => {
  const deploy = (token: string) =>
    app.inject({ method: "POST", url: "/deployments", headers: as(token), payload: { repoUrl: "https://github.com/a/shared" } });
  const [a, b] = [await deploy(alice), await deploy(bob)];
  assert.deepEqual([a.statusCode, b.statusCode], [202, 202]);
  assert.notEqual(a.json().projectId, b.json().projectId);
});

test("only lets GitHub accounts on the list sign in", async () => {
  const refused = await signIn("mallory");
  assert.deepEqual([refused.statusCode, refused.json()], [403, { error: "not-allowed" }]);
  assert.equal((await db.select().from(users).where(eq(users.githubLogin, "mallory"))).length, 0);
  assert.equal((await signIn("numbered")).statusCode, 201);
  assert.equal((await signIn("wrong-code")).statusCode, 502);
  assert.deepEqual(exchanges[0], {
    client_id: "client",
    client_secret: "secret",
    code: "alice",
    code_verifier: verifier,
    redirect_uri: "https://dash.example.com/login/callback",
  });
});

test("does not give an account to someone who takes over its old name", async () => {
  assert.equal((await signIn("new-alice")).statusCode, 403);
  assert.equal((await signIn("renamed-alice")).statusCode, 403, "the new name is not on the list");
  assert.equal((await signIn("new-alice")).statusCode, 403, "and trying does not free the old one");
  assert.equal((await signIn("alice")).statusCode, 201);
});

test("ends sessions: signing out, expiry and removal from the list", async () => {
  const works = async (token: string) => (await call("GET", "/me", as(token))).statusCode === 200;
  const { token, expiresAt } = (await signIn("bob")).json();
  const days = (Date.parse(expiresAt) - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days <= 7);
  const tokenHash = createHash("sha256").update(token).digest("hex");
  assert.ok(!JSON.stringify(await db.select().from(sessions)).includes(token), "only a hash is saved");
  assert.ok(await works(token));

  await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.tokenHash, tokenHash));
  assert.ok(!(await works(token)), "expired");

  const other = (await signIn("bob")).json().token;
  assert.equal((await app.inject({ method: "DELETE", url: "/sessions/current", headers: as(other) })).statusCode, 204);
  assert.ok(!(await works(other)), "signed out");
  assert.ok(await works(bob), "other sessions stay");

  allowed.splice(allowed.indexOf("bob"), 1);
  assert.ok(!(await works(bob)), "removed from the list");
  allowed.push("bob");
});

test("limits attempts to sign in for each client", async () => {
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await signIn("wrong-code", "203.0.113.5")).statusCode);
  assert.deepEqual(codes.slice(9), [502, 429, 429]);
  assert.equal((await signIn("wrong-code", "203.0.113.6")).statusCode, 502);
});

test("rejects web pages that call the API through the browser", async () => {
  const get = (headers: Record<string, string>) => app.inject({ url: "/projects", headers: { ...as(alice), ...headers } });
  assert.equal((await get({ host: "127.0.0.1:4000" })).statusCode, 200);
  for (const host of ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example:4000"]) {
    assert.equal((await get({ host })).statusCode, 421, host);
  }
  for (const origin of ["http://evil.example", "null", "http://127.0.0.1:3000"]) {
    assert.equal((await get({ host: "127.0.0.1:4000", origin })).statusCode, 403, origin);
  }
});
