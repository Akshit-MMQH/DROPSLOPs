import assert from "node:assert/strict";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadEnv } from "@dropslop/config";
import { type Db, deployments, projects } from "@dropslop/db";
import {
  BuildLog,
  createRedis,
  type LogLimits,
  type LogLine,
  logStreamKey,
  publishEnd,
  saveUnsavedLines,
} from "@dropslop/services";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestApp, createTestDb, localUser } from "./helpers.ts";

const env = loadEnv(["REDIS_URL"]);
const redis = createRedis(env.REDIS_URL);
let app: FastifyInstance;
let ownerId: string;
const created: string[] = [];
let db: Db;
let port: number;

before(async () => {
  db = await createTestDb("dropslop_test_api");
  ownerId = await localUser(db);
  app = createTestApp(db, { redis, limits: { logStreams: 1000, requestsPerMinute: 100_000 } });
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
});

after(async () => {
  await app.close();
  if (created.length > 0) await redis.del(created.map(logStreamKey));
  redis.disconnect();
  await db.$client.end();
});

async function startBuild(options: { secrets?: string[]; limits?: Partial<LogLimits> } = {}) {
  const unique = crypto.randomUUID();
  const [project] = await db
    .insert(projects)
    .values({ ownerId, name: "x", slug: unique, repoUrl: "x" })
    .returning();
  const [deployment] = await db
    .insert(deployments)
    .values({ projectId: project!.id, commitSha: "a".repeat(40), branch: "main", status: "building" })
    .returning();
  const deploymentId = deployment!.id;
  created.push(deploymentId);
  const log = new BuildLog({ db, redis, deploymentId, ...options });
  return {
    id: deploymentId,
    log,
    print: (text: string) => log.write("stdout", Buffer.from(text)),
    async finish() {
      await log.close();
      await db.update(deployments).set({ status: "ready" }).where(eq(deployments.id, deploymentId));
      await publishEnd(redis, deploymentId);
    },
  };
}

/** A minimal EventSource that can lose its connection at any byte. Only complete events count. */
class Client {
  readonly lines: LogLine[] = [];
  lastEventId = "";
  end: { status: string } | null = null;
  readonly statuses: { status: string; stageTimings: object; now: string }[] = [];
  private readonly url: string;

  constructor(id: string) {
    this.url = `http://127.0.0.1:${port}/deployments/${id}/logs/stream`;
  }

  /** Reads until the log ends, or until the connection is cut after the given number of bytes. */
  connect(cutAfterBytes = Number.POSITIVE_INFINITY): Promise<void> {
    return new Promise((resolve, reject) => {
      const headers = this.lastEventId ? { "last-event-id": this.lastEventId } : {};
      const request = get(this.url, { headers }, (response) => {
        assert.equal(response.statusCode, 200);
        assert.equal(response.headers["content-type"], "text/event-stream");
        let bytes = 0;
        let buffer = Buffer.alloc(0);
        response.on("data", (chunk: Buffer) => {
          const usable = chunk.subarray(0, Math.max(0, cutAfterBytes - bytes));
          bytes += chunk.length;
          buffer = Buffer.concat([buffer, usable]);
          for (let at = buffer.indexOf("\n\n"); at !== -1; at = buffer.indexOf("\n\n")) {
            this.receive(buffer.subarray(0, at).toString());
            buffer = buffer.subarray(at + 2);
          }
          if (bytes >= cutAfterBytes) request.destroy();
        });
        response.on("error", () => {});
        response.on("close", resolve);
      });
      request.on("error", (error) => (bytesCut(error) ? resolve() : reject(error)));
    });
  }

  private receive(block: string) {
    const fields = new Map(block.split("\n").map((line) => line.split(/: (.*)/s, 2) as [string, string]));
    const data = JSON.parse(fields.get("data") ?? "null");
    if (fields.has("id")) this.lastEventId = fields.get("id")!;
    if (fields.get("event") === "line") this.lines.push(data);
    if (fields.get("event") === "status") this.statuses.push(data);
    if (fields.get("event") === "end") this.end = data;
  }
}

const bytesCut = (error: NodeJS.ErrnoException) => error.code === "ECONNRESET";

function assertComplete(client: Client, count: number) {
  assert.deepEqual(client.end, { status: "ready", errorReason: null });
  // Compares every number, so this fails on a missing, repeated or misplaced line.
  assert.deepEqual(
    client.lines.map((line) => line.seq),
    Array.from({ length: count }, (_, index) => index + 1),
  );
  assert.deepEqual(
    client.lines.map((line) => line.message),
    Array.from({ length: count }, (_, index) => `line ${index + 1}`),
  );
}

/** Prints numbered lines for about two seconds, like a build that is running. */
async function printSlowly(build: Awaited<ReturnType<typeof startBuild>>, count: number) {
  for (let i = 1; i <= count; i++) {
    build.print(`line ${i}\n`);
    if (i % (count / 100) === 0) await sleep(20);
  }
}

describe("log stream", { concurrency: true }, () => {
  it("resumes without missing or repeated lines when the connection keeps dropping", async () => {
    const build = await startBuild();
    const running = printSlowly(build, 5000).then(build.finish);
    const client = new Client(build.id);
    let connections = 0;
    while (!client.end) {
      connections += 1;
      // Different sizes, so connections break in the middle of events too.
      await client.connect(3000 + ((connections * 7919) % 40_000));
      await sleep((connections * 37) % 120);
    }
    await running;
    assert.ok(connections > 10, `expected many reconnections, got ${connections}`);
    assertComplete(client, 5000);
  });

  it("replays everything to a page that is refreshed during the build", async () => {
    const build = await startBuild();
    const running = printSlowly(build, 2000).then(build.finish);
    const early = new Client(build.id);
    const following = early.connect();
    await sleep(900);
    const refreshed = new Client(build.id);
    await Promise.all([following, refreshed.connect(), running]);
    assertComplete(early, 2000);
    assertComplete(refreshed, 2000);
  });

  it("stays complete when Redis loses the stream", async () => {
    const build = await startBuild();
    const lines = (from: number, to: number) => {
      for (let i = from; i <= to; i++) build.print(`line ${i}\n`);
    };
    lines(1, 500);
    await sleep(250); // Published, but not yet saved
    await redis.del(logStreamKey(build.id));
    lines(501, 1000);
    await sleep(250);
    // Redis now starts at line 501, and Postgres is still empty.
    const client = new Client(build.id);
    const following = client.connect();
    await sleep(1000);
    await build.finish();
    await following;
    assertComplete(client, 1000);
  });

  it("resumes after the build has finished and Redis has expired", async () => {
    const build = await startBuild();
    const client = new Client(build.id);
    build.print("line 1\nline 2\n");
    await client.connect(200);
    build.print("line 3\nline 4\n");
    await build.finish();
    await redis.del(logStreamKey(build.id));
    await client.connect();
    assertComplete(client, 4);
  });

  it("gives every line a number, time and stage", async () => {
    const build = await startBuild();
    build.print("a\n");
    build.log.stage = "build";
    build.print("b\n");
    await build.finish();
    const client = new Client(build.id);
    await client.connect();
    assert.deepEqual(client.lines.map((l) => [l.seq, l.stage, l.message]), [[1, "clone", "a"], [2, "build", "b"]]);
    for (const line of client.lines) assert.ok(Date.now() - Date.parse(line.time) < 60_000);
  });

  it("saves lines that a crashed worker only published", async () => {
    const build = await startBuild();
    build.print("line 1\nline 2\n");
    await sleep(400); // Published, but not yet saved. Nothing else is written by this build.
    await saveUnsavedLines(db, redis, build.id);
    await db.update(deployments).set({ status: "ready" }).where(eq(deployments.id, build.id));
    const client = new Client(build.id);
    await client.connect();
    assertComplete(client, 2);
    await build.log.close();
  });

  it("removes secrets and enforces the size limit before anything is stored", async () => {
    const secret = "correct-horse-battery";
    const build = await startBuild({ secrets: [secret], limits: { lines: 5 } });
    build.print("key=correct-hor");
    build.print("se-battery done\n"); // Split across two chunks
    build.print(`${"x".repeat(3990)}${secret}${"y".repeat(9000)}\n`); // Across the cut of a long line
    build.print("\u001b[31mred\u001b[0m\n");
    for (let i = 0; i < 100; i++) build.print("spam\n");
    build.log.system("The build failed");
    await build.finish();
    const client = new Client(build.id);
    await client.connect();
    const messages = client.lines.map((line) => line.message);
    assert.equal(messages[0], "key=[REDACTED] done");
    assert.match(messages[1]!, /^x{3990}\[REDACTED\]… \[line shortened\]$/);
    assert.deepEqual(messages.slice(2), ["red", "spam", "spam", "Log limit reached. Further output is not shown.", "The build failed"]);
    const stored = JSON.stringify(await redis.xrange(logStreamKey(build.id), "-", "+"));
    assert.ok(stored.includes("spam") && !stored.includes("correct-hor"));
  });

  it("sends the stage times when a new stage starts and when the build ends", async () => {
    const build = await startBuild();
    const client = new Client(build.id);
    const following = client.connect();
    const save = (values: Partial<typeof deployments.$inferInsert>) =>
      db.update(deployments).set(values).where(eq(deployments.id, build.id));
    while (client.statuses.length === 0) await sleep(10);
    const startedAt = new Date().toISOString();
    await save({ stageTimings: { clone: { startedAt } } });
    build.print("a\n");
    await sleep(300);
    const install = { startedAt: new Date().toISOString() };
    await save({ stageTimings: { clone: { startedAt, finishedAt: install.startedAt }, install } });
    build.log.stage = "install";
    build.print("b\n");
    await sleep(300);
    await build.finish();
    await following;
    assert.deepEqual(
      client.statuses.map((s) => [s.status, Object.keys(s.stageTimings).length]),
      [["building", 0], ["building", 1], ["building", 2], ["ready", 2]],
    );
    assert.ok(Math.abs(Date.parse(client.statuses[0]!.now) - Date.now()) < 60_000);
  });

  it("stops reading output that takes too long to search for secrets", async () => {
    const build = await startBuild({ limits: { milliseconds: 0 } });
    build.print("one\ntwo\n");
    await build.finish();
    const client = new Client(build.id);
    await client.connect();
    assert.deepEqual(client.lines.map((line) => line.message), ["Log limit reached. Further output is not shown."]);
  });

  it("counts what the build printed, not what is left after masking", async () => {
    const secret = "z".repeat(1000);
    const build = await startBuild({ secrets: [secret], limits: { characters: 3500 } });
    for (let i = 0; i < 10; i++) build.print(`${secret}\n`);
    await build.finish();
    const client = new Client(build.id);
    await client.connect();
    assert.equal(client.lines.filter((line) => line.message === "[REDACTED]").length, 3);
  });

  it("limits how many logs a user can follow at once", async () => {
    const strict = createTestApp(db, { redis, limits: { logStreams: 2 } });
    const address = await strict.listen({ host: "127.0.0.1", port: 0 });
    const build = await startBuild();
    const open = async () => {
      const closer = new AbortController();
      const { status } = await fetch(`${address}/deployments/${build.id}/logs/stream`, { signal: closer.signal });
      return { status, close: () => closer.abort() };
    };
    const [first, second, third] = [await open(), await open(), await open()];
    assert.deepEqual([first.status, second.status, third.status], [200, 200, 429]);
    first.close();
    await sleep(100);
    const fourth = await open();
    assert.equal(fourth.status, 200, "closing one makes room");
    second.close();
    fourth.close();
    await build.finish();
    await strict.close();
  });

  it("rejects an invalid position and an unknown deployment", async () => {
    const build = await startBuild();
    await build.finish();
    const url = `http://127.0.0.1:${port}/deployments/${build.id}/logs/stream`;
    assert.equal((await fetch(url, { headers: { "last-event-id": "1; drop" } })).status, 400);
    assert.equal((await fetch(url.replace(build.id, crypto.randomUUID()))).status, 404);
  });
});
