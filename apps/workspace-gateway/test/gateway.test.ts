import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, request as httpRequest, type Server } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type AgentMessage, CLOSE, type ClientMessage } from "@dropslop/shared";
import { WebSocket, WebSocketServer } from "ws";
import { createGateway, type GatewayOptions } from "../src/gateway.ts";

const ID = "11111111-2222-3333-4444-555555555555";
const ALICE = "a".repeat(43);
const BOB = "b".repeat(43);
const RELAY_TOKEN = "f".repeat(64);
const DASHBOARD = "http://127.0.0.1:3000";
const TERMINAL = "0123456789abcdef";

const list: ClientMessage = { channel: "files", type: "list", id: 1, path: "" };
const done: AgentMessage = { channel: "files", type: "done", id: 1 };
const outputOf = (bytes: Buffer, offset = 0): AgentMessage => ({ channel: "terminal", type: "output", terminal: TERMINAL, offset, data: bytes.toString("base64") });

const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
async function listen(server: Server, port = 0) {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return portOf(server);
}

/** Stands for the API: the workspace belongs to Alice. */
let status: string;
let users: Set<string>;
let apiWorks: boolean;
const api = createServer((request, response) => {
  const token = request.headers.authorization?.replace("Bearer ", "") ?? "";
  const answer = (code: number, body: object) => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (!apiWorks) return answer(500, {});
  if (request.headers.origin !== undefined) return answer(403, {});
  if (!users.has(token)) return answer(401, {});
  if (request.url !== `/workspaces/${ID}` || token !== ALICE || status === "deleted") return answer(404, {});
  answer(200, { id: ID, status });
});

/** Stands for the relay and the agent behind it. */
let agents: { socket: WebSocket; url: string; headers: IncomingHttpHeaders; messages: string[] }[] = [];
let onAgent: (socket: WebSocket) => void;
const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
relay.on("connection", (socket, request) => {
  const agent = { socket, url: request.url!, headers: request.headers, messages: [] as string[] };
  agents.push(agent);
  socket.on("message", (data) => agent.messages.push(String(data)));
  socket.on("error", () => {});
  onAgent(socket);
});

let apiUrl: string;
const gateways: ReturnType<typeof createGateway>[] = [];
async function startGateway(options: Partial<GatewayOptions> = {}) {
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  const gateway = createGateway({
    dashboard: new URL(DASHBOARD),
    isPublic: false,
    port,
    apiUrl,
    relay: { url: `ws://127.0.0.1:${portOf(relay)}`, token: RELAY_TOKEN },
    ...options,
    limits: { attemptsPerMinute: 1000, ...options.limits },
  });
  gateways.push(gateway);
  await listen(gateway.server, port);
  return port;
}

before(async () => {
  apiUrl = `http://127.0.0.1:${await listen(api)}`;
});
beforeEach(() => {
  agents = [];
  status = "running";
  users = new Set([ALICE, BOB]);
  apiWorks = true;
  onAgent = () => {};
});
afterEach(async () => {
  for (const gateway of gateways.splice(0)) gateway.stop();
  for (const { socket } of agents) socket.terminate();
});
after(() => {
  api.close();
  relay.close();
});

interface Visit {
  path?: string;
  headers?: Record<string, string>;
}
const aliceVisits = { origin: DASHBOARD, cookie: `dropslop_session=${ALICE}` };

/** Opens a connection like a browser. Resolves to the HTTP status if it is refused. */
function visit(port: number, { path = `/workspace-socket/${ID}`, headers = aliceVisits }: Visit = {}): Promise<WebSocket | number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    socket.once("open", () => resolve(socket));
    socket.once("unexpected-response", (_request, response) => {
      resolve(response.statusCode!);
      socket.terminate();
    });
    socket.on("error", reject);
  });
}
async function open(port: number, options?: Visit) {
  const socket = await visit(port, options);
  if (typeof socket === "number") throw new Error(`refused with status ${socket}`);
  return socket;
}
const closing = async (socket: WebSocket) => ((await once(socket, "close")) as [number])[0];

async function waitFor(what: string, check: () => unknown, seconds = 5) {
  const deadline = Date.now() + seconds * 1000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Waited ${seconds} seconds for this: ${what}`);
    await sleep(5);
  }
}

test("connects the owner with the agent, and passes on messages in both directions", async () => {
  const port = await startGateway();
  onAgent = (socket) => socket.on("message", () => socket.send(` {"id":1, "type":"done",  "channel":"files"} `));
  for (const headers of [aliceVisits, { ...aliceVisits, origin: "http://localhost:3000" }, { ...aliceVisits, cookie: `theme=dark; dropslop_session=${ALICE}; x=y` }]) {
    const browser = await open(port, { headers });
    browser.send(`{ "type": "list",\n "path": "", "id": 1, "channel": "files" }`);
    const [data] = await once(browser, "message");
    assert.deepEqual(JSON.parse(String(data)), done);
    const agent = agents.at(-1)!;
    // Written anew, in the same form whatever was sent
    assert.equal(agent.messages[0], JSON.stringify(list));
    assert.equal(agent.url, `/${ID}`);
    assert.equal(agent.headers.authorization, `Bearer ${RELAY_TOKEN}`);
    assert.ok(!JSON.stringify(agent.headers).includes(ALICE), "the session stays here");
    browser.close();
    await once(agent.socket, "close");
  }
});

test("refuses everyone else before there is a connection", async () => {
  const port = await startGateway();
  const refused: [number, string, Visit][] = [
    [401, "not signed in", { headers: { origin: DASHBOARD } }],
    [401, "an unknown session", { headers: { ...aliceVisits, cookie: `dropslop_session=${"x".repeat(43)}` } }],
    [401, "something that is no session", { headers: { ...aliceVisits, cookie: `dropslop_session=${ALICE}%0d%0ahost:x` } }],
    [401, "the cookie of another setup", { headers: { ...aliceVisits, cookie: `__Host-dropslop_session=${ALICE}` } }],
    [404, "another user", { headers: { ...aliceVisits, cookie: `dropslop_session=${BOB}` } }],
    [404, "another workspace", { path: `/workspace-socket/${ID.replace("1", "2")}` }],
    [403, "no origin", { headers: { cookie: aliceVisits.cookie } }],
    ...["null", "http://evil.example", "http://site.localhost:4002", "http://127.0.0.1:4002", "https://127.0.0.1:3000", "http://127.0.0.1:3000.evil.example", "http://127.0.0.1", `http://127.0.0.1:${port}`, `${DASHBOARD}/`]
      .map((origin): [number, string, Visit] => [403, `the origin ${origin}`, { headers: { ...aliceVisits, origin } }]),
    ...["evil.example", `evil.example:${port}`, "127.0.0.1:3000", "127.0.0.1"]
      .map((host): [number, string, Visit] => [421, `the host ${host}`, { headers: { ...aliceVisits, host } }]),
    ...["/", "/health", `/${ID}`, "/workspace-socket/", `/workspace-socket/${ID}/`, `/workspace-socket/${ID}?x`, `/workspace-socket/../${ID}`, `/workspace-socket/${ID.slice(1)}`, "/workspace-socket/..%2f..%2fprojects"]
      .map((path): [number, string, Visit] => [404, `the path ${path}`, { path }]),
  ];
  for (const [expected, name, options] of refused) assert.equal(await visit(port, options), expected, name);
  for (const state of ["creating", "sleeping", "waking", "failed"]) {
    status = state;
    assert.equal(await visit(port), 409, state);
  }
  status = "deleted";
  assert.equal(await visit(port), 404);
  apiWorks = false;
  assert.equal(await visit(port), 503);
  assert.equal(agents.length, 0, "no agent heard of any of this");

  const answer = await fetch(`http://127.0.0.1:${port}/workspace-socket/${ID}`, { headers: { cookie: aliceVisits.cookie } });
  assert.equal(answer.status, 404, "without an upgrade");
});

test("in a public setup, only answers to the public address", async () => {
  const port = await startGateway({ dashboard: new URL("https://dash.example.com"), isPublic: true });
  const headers = { host: "dash.example.com", origin: "https://dash.example.com", cookie: `__Host-dropslop_session=${ALICE}` };
  (await open(port, { headers })).terminate();
  assert.equal(await visit(port, { headers: { ...headers, cookie: aliceVisits.cookie } }), 401, "anyone could have planted this one");
  assert.equal(await visit(port, { headers: { ...headers, origin: "http://dash.example.com" } }), 403);
  assert.equal(await visit(port, { headers: { ...headers, origin: DASHBOARD } }), 403);
  assert.equal(await visit(port, { headers: { ...headers, host: `127.0.0.1:${port}` } }), 421);
});

test("ends a connection as soon as one side sends something that is not valid", async () => {
  const port = await startGateway();
  const big = JSON.stringify(outputOf(Buffer.alloc(40_000)));
  for (const data of ["", "hello", "{}", JSON.stringify(done), JSON.stringify({ ...list, more: 1 }), Buffer.from(JSON.stringify(list))]) {
    const browser = await open(port);
    await waitFor("the agent", () => agents.at(-1)?.socket.readyState === WebSocket.OPEN);
    browser.send(data);
    assert.equal(await closing(browser), CLOSE.invalid);
    await waitFor("the agent to be left", () => agents.at(-1)!.socket.readyState === WebSocket.CLOSED);
    assert.deepEqual(agents.at(-1)!.messages, []);
  }
  for (const data of ["<script>", JSON.stringify(list), JSON.stringify({ ...done, problem: "x" }), big, Buffer.from(JSON.stringify(done)), "x".repeat(4_000_000)]) {
    onAgent = (socket) => socket.send(data);
    const browser = await open(port);
    const seen: unknown[] = [];
    browser.on("message", (message) => seen.push(message));
    assert.ok([CLOSE.invalid, CLOSE.unavailable].includes((await closing(browser)) as 4400));
    assert.deepEqual(seen, [], "the browser got none of it");
  }
});

/** A hostile agent: sends as much as the connection takes, without waiting for any confirmation. */
function flood(socket: WebSocket, message: string) {
  const sent = { bytes: 0 };
  const more = () => {
    while (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 1_000_000) {
      socket.send(message, () => (sent.bytes += message.length));
    }
    if (socket.readyState === WebSocket.OPEN) setTimeout(more, 1);
  };
  more();
  return sent;
}

/** A browser that answers the handshake and then reads only when the test says so. */
async function openRaw(port: number): Promise<Socket> {
  const socket = connect(port, "127.0.0.1");
  const headers = { host: `127.0.0.1:${port}`, upgrade: "websocket", connection: "upgrade", "sec-websocket-version": "13", "sec-websocket-key": Buffer.alloc(16).toString("base64"), ...aliceVisits };
  socket.write(`GET /workspace-socket/${ID} HTTP/1.1\r\n${Object.entries(headers).map((header) => `${header.join(": ")}\r\n`).join("")}\r\n`);
  const [answer] = await once(socket, "data");
  assert.match(String(answer), /^HTTP\/1\.1 101 /);
  socket.pause();
  return socket;
}

describe("with a browser that does not keep up", () => {
  const message = JSON.stringify(outputOf(Buffer.alloc(32_000)));

  test("stops reading from the agent, so that memory stays the same", async () => {
    const port = await startGateway({ limits: { checkMs: 2500 } });
    let sent = { bytes: 0 };
    onAgent = (socket) => (sent = flood(socket, message));
    const browsers = await Promise.all([1, 2, 3].map(() => openRaw(port)));
    await sleep(1000);
    const memory = () => process.memoryUsage().rss / 1e6;
    const [before, bytes] = [memory(), sent.bytes];
    await sleep(1500);
    assert.ok(sent.bytes < 20_000_000, `${sent.bytes} bytes accepted`);
    assert.equal(sent.bytes, bytes, "nothing more after the first second");
    assert.ok(memory() - before < 30, `${memory() - before} MB more`);
    // Nobody is there any more, as far as anyone can tell.
    await waitFor("the end", () => agents.every(({ socket }) => socket.readyState === WebSocket.CLOSED), 6);
    for (const browser of browsers) browser.destroy();
  });

  test("one that is only slow gets everything, in order", async () => {
    const port = await startGateway();
    const count = 400;
    onAgent = async (socket) => {
      for (let i = 0; i < count; i++) {
        while (socket.bufferedAmount > 500_000) await sleep(1);
        socket.send(JSON.stringify(outputOf(Buffer.alloc(32_000, i % 256), i * 32_000)));
      }
    };
    const browser = await open(port);
    const offsets: number[] = [];
    browser.on("message", (data) => {
      const { offset, data: content } = JSON.parse(String(data));
      assert.ok(Buffer.from(content, "base64").equals(Buffer.alloc(32_000, offsets.length % 256)));
      offsets.push(offset);
      if (offsets.length % 50 === 0) {
        browser.pause();
        setTimeout(() => browser.resume(), 100);
      }
    });
    await waitFor("everything", () => offsets.length === count, 20);
    assert.deepEqual(offsets, Array.from({ length: count }, (_, i) => i * 32_000));
    browser.terminate();
  });
});

test("a hostile agent does not slow down the others", async () => {
  const port = await startGateway();
  const tiny = JSON.stringify(done);
  let first = true;
  let sent = { bytes: 0 };
  onAgent = (socket) => {
    if (first) sent = flood(socket, tiny);
    else socket.on("message", () => socket.send(tiny));
    first = false;
  };
  const victim = await open(port);
  let received = 0;
  victim.on("message", () => (received += 1));
  const other = await open(port);
  const times: number[] = [];
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const at = performance.now();
    other.send(JSON.stringify(list));
    await once(other, "message");
    times.push(performance.now() - at);
    await sleep(20);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  assert.ok(median < 50, `${median} ms`);
  const perSecond = received / ((Date.now() - start) / 1000);
  assert.ok(perSecond < 25_000, `${perSecond} messages a second, of ${sent.bytes / tiny.length} sent`);
  victim.terminate();
  other.terminate();
});

describe("checks again all the time", () => {
  for (const [name, change, code] of [
    ["signed out", () => users.delete(ALICE), CLOSE.signedOut],
    ["deleted", () => (status = "deleted"), CLOSE.notFound],
    ["asleep", () => (status = "sleeping"), CLOSE.notRunning],
  ] as const) {
    test(`ends the connection once the visitor or workspace is ${name}`, async () => {
      const port = await startGateway({ limits: { checkMs: 200 } });
      const browser = await open(port);
      const closed = closing(browser);
      await sleep(500);
      assert.equal(browser.readyState, WebSocket.OPEN);
      change();
      assert.equal(await closed, code);
      await waitFor("the agent to be left", () => agents[0]!.socket.readyState === WebSocket.CLOSED);
    });
  }

  test("a short failure of the API ends nothing, a long one ends everything", async () => {
    const port = await startGateway({ limits: { checkMs: 300 } });
    const browser = await open(port);
    const closed = closing(browser);
    apiWorks = false;
    await sleep(450);
    apiWorks = true;
    await sleep(600);
    assert.equal(browser.readyState, WebSocket.OPEN);
    apiWorks = false;
    assert.equal(await closed, CLOSE.unavailable);
  });

  test("says why when the agent is gone", async () => {
    const port = await startGateway();
    const browser = await open(port);
    await waitFor("the agent", () => agents.length === 1);
    status = "sleeping";
    agents[0]!.socket.terminate();
    assert.equal(await closing(browser), CLOSE.notRunning, "right away, not at the next check");
    status = "running";
    const second = await open(port);
    await waitFor("the agent", () => agents.length === 2);
    agents[1]!.socket.terminate();
    assert.equal(await closing(second), CLOSE.unavailable);
  });

  test("leaves an agent that does not answer any more", async () => {
    const port = await startGateway({ limits: { checkMs: 300 } });
    onAgent = (socket) => socket.pause();
    assert.equal(await closing(await open(port)), CLOSE.unavailable);
  });
});

test("limits connections and attempts", async () => {
  const port = await startGateway({ limits: { perWorkspace: 2, attemptsPerMinute: 8 } });
  const [first, second] = [await open(port), await open(port)];
  assert.equal(await visit(port), 429, "two are enough");
  first.close();
  await once(first, "close");
  await waitFor("the place to be free", () => agents[0]!.socket.readyState === WebSocket.CLOSED);
  const third = await open(port);
  const answers: (WebSocket | number)[] = [];
  for (let i = 0; i < 6; i++) answers.push(await visit(port, { headers: { ...aliceVisits, cookie: "" } }));
  assert.deepEqual(answers, [401, 401, 401, 401, 429, 429]);
  for (const socket of [second, third]) socket.terminate();
});

test("reports whether it can do its work", async () => {
  const port = await startGateway();
  const read = () =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      httpRequest({ port, host: "127.0.0.1", path: "/health" }, async (response) => {
        let body = "";
        for await (const chunk of response) body += chunk;
        resolve({ status: response.statusCode!, body });
      }).on("error", reject).end();
    });
  const { status, body } = await read();
  // The API and the relay of these tests have no such page.
  assert.deepEqual([status, JSON.parse(body)], [503, { service: "workspace-gateway", status: "error", checks: { api: "error", relay: "error" } }]);
  assert.ok(!body.includes(RELAY_TOKEN));
});
