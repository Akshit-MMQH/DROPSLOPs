// The API, the workspace manager, the relay, the gateway and the agent, as they work together.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { loadEnv } from "@dropslop/config";
import { sessions, users, workspaces } from "@dropslop/db";
import { createRedis } from "@dropslop/services";
import { type AgentMessage, agentMessage, CLOSE, type ClientMessage, parseMessage, type TerminalInfo } from "@dropslop/shared";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { createTestApp } from "../../api/test/helpers.ts";
import { WorkspaceManager } from "../../workspace-manager/src/manager.ts";
import { addWorkspace, setUp, shell, startProxy, stopProxy, tearDown, waitFor, waitForStatus } from "../../workspace-manager/test/harness.ts";
import { createGateway } from "../src/gateway.ts";

const ORIGIN = "http://127.0.0.1:3000";
const RELAY_TOKEN = randomBytes(32).toString("hex");
const redis = createRedis(loadEnv(["REDIS_URL"]).REDIS_URL);

let context: Awaited<ReturnType<typeof setUp>>;
let manager: WorkspaceManager;
let app: ReturnType<typeof createTestApp>;
let gateway: ReturnType<typeof createGateway>;
let port: number;
let relayPort: number;
let id: string;
let alice: string;
let bob: string;

async function startGateway(at = 0) {
  if (at === 0) {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    at = (probe.address() as AddressInfo).port;
    probe.close();
  }
  port = at;
  gateway = createGateway({
    dashboard: new URL(ORIGIN),
    isPublic: false,
    port,
    apiUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
    relay: { url: `ws://127.0.0.1:${relayPort}`, token: RELAY_TOKEN },
    limits: { checkMs: 1000 },
  });
  gateway.server.listen(port, "127.0.0.1");
  await once(gateway.server, "listening");
}
async function stopGateway() {
  const closed = once(gateway.server, "close");
  gateway.stop();
  await closed;
}

async function signIn(userId: string) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await context.db.insert(sessions).values({ tokenHash, userId, expiresAt: new Date(Date.now() + 3_600_000) });
  return token;
}

before(async () => {
  const [proxyPort, created] = await Promise.all([startProxy("gateway", { relayToken: RELAY_TOKEN }), setUp("gateway")]);
  relayPort = proxyPort!;
  context = created;
  manager = new WorkspaceManager(context);
  await manager.start();
  app = createTestApp(context.db, { redis, signIn: { clientId: "x", clientSecret: "x", allowed: ["alice", "bob"] } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  await startGateway();

  id = await addWorkspace(context.db);
  const [workspace] = await context.db.select().from(workspaces).where(eq(workspaces.id, id));
  await context.db.update(users).set({ githubId: 1, githubLogin: "alice" }).where(eq(users.id, workspace!.ownerId));
  const [other] = await context.db.insert(users).values({ githubId: 2, githubLogin: "bob" }).returning();
  [alice, bob] = await Promise.all([signIn(workspace!.ownerId), signIn(other!.id)]);
  await manager.changed(id);
  await waitForStatus(context.db, id, "running");
  // A program that takes a while, and prints all the time.
  await shell(context, id, `cd repo && echo '{ "scripts": { "postinstall": "for i in $(seq 1 50); do echo step-$i.; sleep 0.1; done" } }' > package.json`);
});
after(async () => {
  await stopGateway();
  await app.close();
  await manager.stop();
  await tearDown(context);
  await stopProxy("gateway");
  redis.disconnect();
});

/** Like the page in a browser. */
async function visit(token: string | null, origin = ORIGIN): Promise<WebSocket | number> {
  return new Promise((resolve, reject) => {
    const headers = { origin, ...(token && { cookie: `dropslop_session=${token}` }) };
    const socket = new WebSocket(`ws://127.0.0.1:${port}/workspace-socket/${id}`, { headers });
    socket.once("open", () => resolve(socket));
    socket.once("unexpected-response", (_request, response) => resolve(response.statusCode!));
    socket.on("error", reject);
  });
}
async function open(token = alice) {
  const socket = await waitFor("a connection", async () => {
    const socket = await visit(token);
    if (typeof socket === "number") throw new Error(`refused with status ${socket}`);
    // The agent needs a moment to start, and the gateway closes the connection until then.
    const isOpen = await Promise.race([once(socket, "message"), once(socket, "close").then(() => null)]);
    return isOpen && { socket, first: isOpen };
  });
  const page = { socket: socket.socket, text: "", next: 0, terminals: [] as TerminalInfo[], opened: null as string | null, send: (message: ClientMessage) => socket.socket.send(JSON.stringify(message)) };
  const receive = (message: AgentMessage) => {
    if (message.type === "terminals") page.terminals = message.terminals;
    if (message.type === "opened") page.opened = message.terminal;
    if (message.type !== "output") return;
    const data = Buffer.from(message.data, "base64");
    page.text += data;
    page.next = message.offset + data.length;
    page.send({ channel: "terminal", type: "ack", terminal: message.terminal, offset: page.next });
  };
  socket.socket.on("message", (data) => receive(parseMessage(agentMessage, String(data))!));
  receive(parseMessage(agentMessage, String(socket.first[0]))!);
  return page;
}
const size = { cols: 100, rows: 30 };
const steps = (text: string) => [...text.matchAll(/step-(\d+)\./g)].map(([, step]) => Number(step));
const all = Array.from({ length: 50 }, (_, i) => i + 1);

test("a page that is loaded again during npm install returns to the same terminal, and nobody else gets there", async () => {
  const first = await open();
  assert.deepEqual(first.terminals, []);
  first.send({ channel: "terminal", type: "open", id: 1, ...size });
  const terminal = await waitFor("the terminal", async () => first.opened);
  first.send({ channel: "terminal", type: "attach", terminal, ...size, after: null });
  first.send({ channel: "terminal", type: "input", terminal, data: "npm install --foreground-scripts\r" });
  await waitFor("npm install to print something", async () => steps(first.text).includes(10));
  first.socket.terminate();

  // While it goes on:
  assert.equal(await visit(bob), 404, "another user");
  assert.equal(await visit(null), 401, "someone who has not signed in");
  assert.equal(await visit(alice, "http://evil.example"), 403, "another page in the owner's browser");

  const second = await open();
  assert.deepEqual(second.terminals, [{ id: terminal, number: 1, exitCode: null }]);
  second.send({ channel: "terminal", type: "attach", terminal, ...size, after: null });
  await waitFor("what was printed before", async () => steps(second.text).includes(10));
  assert.ok(!steps(second.text).includes(50), "it is still running");

  // The gateway can be started again at any time too.
  await stopGateway();
  await startGateway(port);
  const third = await open();
  third.send({ channel: "terminal", type: "attach", terminal, ...size, after: second.next });
  await waitFor("the end", async () => /up to date|added \d+|audited/.test(third.text), 30);
  assert.deepEqual(steps(second.text + third.text), all, "every line once");
  assert.match(second.text, /npm install --foreground-scripts/);
  third.socket.terminate();
});

test("the connection ends when the owner signs out, and when the workspace stops", async () => {
  const signedIn = await signIn((await context.db.select().from(workspaces))[0]!.ownerId);
  const [page, other] = [await open(signedIn), await open()];
  const code = once(page.socket, "close");
  await app.inject({ method: "DELETE", url: "/sessions/current", headers: { authorization: `Bearer ${signedIn}`, host: "127.0.0.1" } });
  assert.equal((await code)[0], CLOSE.signedOut);
  assert.equal(other.socket.readyState, WebSocket.OPEN);

  const stopped = once(other.socket, "close");
  const answer = await app.inject({ method: "POST", url: `/workspaces/${id}/stop`, headers: { authorization: `Bearer ${alice}`, host: "127.0.0.1" } });
  assert.equal(answer.statusCode, 200);
  await manager.changed(id);
  assert.equal((await stopped)[0], CLOSE.notRunning);
  assert.equal(await visit(alice), 409);

  await app.inject({ method: "POST", url: `/workspaces/${id}/wake`, headers: { authorization: `Bearer ${alice}`, host: "127.0.0.1" } });
  await manager.changed(id);
  await waitForStatus(context.db, id, "running");
  const awake = await open();
  assert.deepEqual(awake.terminals, [], "programs do not survive this, files do");
  awake.send({ channel: "files", type: "read", id: 1, path: "package.json" });
  const [data] = await once(awake.socket, "message");
  assert.equal(JSON.parse(String(data)).type, "content");
  awake.socket.terminate();
});

test("starts the agent again if something in the workspace stops it", async () => {
  const agentId = "for p in /proc/[0-9]*; do case \"$(tr '\\0' ' ' < $p/cmdline 2>/dev/null)\" in 'node /opt/dropslop/'*) echo ${p#/proc/};; esac; done";
  const before = await shell(context, id, agentId);
  await shell(context, id, `kill -9 ${Number(before)}`);
  const after = await waitFor("another agent", () => shell(context, id, agentId));
  assert.notEqual(after, before);
  const page = await open();
  assert.equal(page.socket.readyState, WebSocket.OPEN);
  assert.equal((await context.db.select().from(workspaces))[0]!.status, "running");
  page.socket.terminate();
});
