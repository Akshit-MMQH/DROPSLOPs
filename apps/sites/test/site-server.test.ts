import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { get } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { loadEnv } from "@dropslop/config";
import { createDb, type Db, deployments, projects, runMigrations, users } from "@dropslop/db";
import { createSiteServer, createStorage, ensureBucket, serviceKeys } from "@dropslop/services";

const DATABASE = "dropslop_test_sites";
const BUCKET = "artifacts-test";
const env = loadEnv(serviceKeys);
/** Few connections, so that a single one that is never given back shows up. */
const storage = createStorage(env, 5);
const servers: ReturnType<typeof createSiteServer>[] = [];
let db: Db;
let id: string;

before(async () => {
  const url = new URL(env.DATABASE_URL);
  const admin = createDb(url.href);
  await admin.$client.query(`drop database if exists ${DATABASE} with (force)`);
  await admin.$client.query(`create database ${DATABASE}`);
  await admin.$client.end();
  url.pathname = DATABASE;
  db = createDb(url.href);
  await runMigrations(db);
  await ensureBucket(storage, BUCKET);

  const [user] = await db.insert(users).values({ email: "a@example.com" }).returning();
  const [project] = await db.insert(projects).values({ ownerId: user!.id, name: "x", slug: "x", repoUrl: "x" }).returning();
  const [deployment] = await db
    .insert(deployments)
    .values({ projectId: project!.id, commitSha: "a".repeat(40), branch: "main", status: "ready" })
    .returning();
  id = deployment!.id;
  const put = (name: string, Body: string | Buffer) =>
    storage.send(new PutObjectCommand({ Bucket: BUCKET, Key: `deployments/${id}/${name}`, Body }));
  await Promise.all([put("index.html", "home"), put("big.bin", randomBytes(20_000_000))]);
});
after(async () => {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  storage.destroy();
  await db.$client.end();
});

async function start(options: Partial<Parameters<typeof createSiteServer>[0]> = {}) {
  const server = createSiteServer({ db, storage, bucket: BUCKET, host: "sites.example", ...options });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const visit = (path = "/", headers: Record<string, string> = {}) =>
    new Promise<number | string>((resolve) => {
      const request = get({ port, path, agent: false, timeout: 3000, headers: { host: `${id}.sites.example`, ...headers } }, (response) => {
        response.resume().on("end", () => resolve(response.statusCode!));
      });
      request.on("timeout", () => request.destroy(new Error("timed out")));
      request.on("error", (error) => resolve(error.message));
    });
  /** Asks for a large file any number of times on one connection, and never reads the answer. */
  const stall = (times: number) => {
    const socket = connect(port, "127.0.0.1");
    socket.pause().on("error", () => {});
    socket.write(`GET /big.bin HTTP/1.1\r\nHost: ${id}.sites.example\r\n\r\n`.repeat(times));
    return socket;
  };
  return { visit, stall };
}

test("keeps serving after visitors who ask for much and leave", async () => {
  const { visit, stall } = await start();
  assert.equal(await visit(), 200);
  const sockets = Array.from({ length: 10 }, () => stall(20));
  await sleep(500);
  for (const socket of sockets) socket.destroy();
  await sleep(300);
  assert.deepEqual(await Promise.all(Array.from({ length: 10 }, () => visit())), Array(10).fill(200));
});

test("disconnects visitors who stop reading", async () => {
  const { visit, stall } = await start({ limits: { idleMs: 1000 } });
  const sockets = Array.from({ length: 5 }, () => stall(1));
  await sleep(300);
  const started = performance.now();
  let answer: number | string;
  // On Linux they get twice the time, so the first visitor behind them can run out of time as well.
  do answer = await visit();
  while (answer !== 200 && performance.now() - started < 4000);
  assert.equal(answer, 200);
  assert.ok(performance.now() - started > 400, "until then, they hold every connection to storage");
  for (const socket of sockets) socket.destroy();
});

test("limits each visitor, not everyone", async () => {
  const { visit } = await start({ isPublic: true, limits: { requestsPerMinute: 3 } });
  const from = (address: string) => visit("/", { "cf-connecting-ip": address });
  const answers = [];
  for (let i = 0; i < 5; i++) answers.push(await from("203.0.113.1"));
  assert.deepEqual(answers, [200, 200, 200, 429, 429]);
  assert.equal(await from("203.0.113.2"), 200);

  const busy = await start({ limits: { requestsAtOnce: 1 } });
  const socket = busy.stall(1);
  await sleep(300);
  assert.equal(await busy.visit(), 429);
  socket.destroy();
  await sleep(200);
  assert.equal(await busy.visit(), 200);
});

test("only serves sites under its own domain", async () => {
  const { visit } = await start({ health: async () => ({ service: "sites", status: "ok", checks: {} }) });
  for (const host of [`${id}.localhost`, `${id}.evil.example`, `a.${id}.sites.example`, "sites.example", `${id}.sites.example.evil`]) {
    assert.equal(await visit("/", { host }), 404, host);
  }
  assert.equal(await visit("/health", { host: "127.0.0.1:4002" }), 200);
  assert.equal(await visit("/health", { host: "anything.example" }), 404);
  await db.update(deployments).set({ filesDeletedAt: new Date() });
  assert.equal(await visit(), 404, "its files were removed");
  await db.update(deployments).set({ filesDeletedAt: null });
});
