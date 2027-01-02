import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { BUILDER_IMAGE, Container, docker, ISOLATED_NETWORK, isolate, removeContainers } from "@dropslop/containers";
import { WebSocket } from "ws";
import { startProxy, stopProxy } from "../../workspace-manager/test/harness.ts";

const TOKEN = "1".repeat(64);
const AGENT = "00000000-0000-4000-8000-00000000000a";
/** Instead of an agent, this one has a program that tells what it gets. */
const SPY = "00000000-0000-4000-8000-00000000000b";
const nameOf = (id: string) => `dropslop-workspace-${id}`;
const PROXY = "dropslop-test-proxy-relay";

const SPY_PROGRAM = `require("node:net").createServer((socket) => socket.once("data", (data) => {
  socket.end("HTTP/1.1 418 No\\r\\ncontent-type: text/plain\\r\\nconnection: close\\r\\n\\r\\n" + data);
})).listen(39100)`;

let port: number;

async function removeAll() {
  await removeContainers([nameOf(AGENT), nameOf(SPY)]);
  await stopProxy("relay");
  for (const id of [AGENT, SPY]) await docker(["network", "rm", nameOf(id)]).catch(() => {});
}

before(async () => {
  await removeAll();
  port = (await startProxy("relay", { relayToken: TOKEN }))!;
  for (const [id, command] of [
    [AGENT, ["sh", "-c", "mkdir -p /workspace/repo && exec node /opt/dropslop/apps/workspace-agent/src/index.ts"]],
    [SPY, ["node", "-e", SPY_PROGRAM]],
  ] as const) {
    await docker(["network", "create", ...ISOLATED_NETWORK, nameOf(id)]);
    await docker(["network", "connect", "--alias=workspace-proxy", nameOf(id), PROXY]);
    await docker([
      "run", "--detach", "--rm", `--name=${nameOf(id)}`,
      ...isolate({ network: nameOf(id), proxy: "workspace-proxy", cpus: 1, memoryMb: 512 }),
      "--tmpfs=/workspace:rw,uid=1000,gid=1000", BUILDER_IMAGE, ...command,
    ]);
  }
});
after(removeAll);

/** Resolves to the connection, or to the status and text of the answer if there is none. */
function connect(path: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }): Promise<WebSocket | { status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    socket.once("open", () => resolve(socket));
    socket.once("unexpected-response", async (_request, response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode!, text });
      socket.terminate();
    });
    socket.on("error", reject);
  });
}
const statusOf = async (path: string, headers?: Record<string, string>) => {
  const answer = await connect(path, headers);
  return answer instanceof WebSocket ? "connected" : answer.status;
};

test("leads to the agent of a workspace", async () => {
  let socket: Awaited<ReturnType<typeof connect>> = { status: 0, text: "" };
  // The agent needs a moment to start.
  for (let attempt = 0; attempt < 50 && !(socket instanceof WebSocket); attempt++) socket = await connect(`/${AGENT}`);
  assert.ok(socket instanceof WebSocket);
  const [data] = await once(socket, "message");
  assert.deepEqual(JSON.parse(String(data)), { channel: "events", type: "terminals", terminals: [] });
  socket.terminate();
});

test("only for the one who knows the token", async () => {
  const wrong = [{}, { authorization: TOKEN }, { authorization: `Bearer ${"2".repeat(64)}` }, { authorization: "Bearer " }, { authorization: `Bearer ${TOKEN}0` }];
  for (const headers of wrong as Record<string, string>[]) {
    assert.equal(await statusOf(`/${AGENT}`, headers), 401, JSON.stringify(headers));
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { headers })).status, 401);
  }
  assert.equal((await fetch(`http://127.0.0.1:${port}/`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 204);
});

test("only to workspaces", async () => {
  for (const path of ["/", "/postgres", `/${PROXY}`, `/${nameOf(AGENT)}`, `/${AGENT}/`, `/${AGENT}.example.com`, `/${AGENT}%00`, `/${AGENT.toUpperCase()}`]) {
    assert.equal(await statusOf(path), 404, path);
  }
  assert.equal(await statusOf("/99999999-0000-4000-8000-000000000000"), 502, "not running");
});

test("does not tell the workspace any secret", async () => {
  const answer = await connect(`/${SPY}`, { authorization: `Bearer ${TOKEN}`, cookie: "dropslop_session=secret", origin: "http://127.0.0.1:3000" });
  assert.ok(!(answer instanceof WebSocket));
  const lines = answer.text.split("\r\n").filter(Boolean).map((line) => line.replace(/(key:).*/, "$1"));
  assert.deepEqual(lines, ["GET / HTTP/1.1", "host: agent", "connection: Upgrade", "upgrade: websocket", "sec-websocket-key:", "sec-websocket-version: 13"]);
});

test("cannot be reached from a workspace, and does not connect workspaces with each other", async () => {
  const addresses = Object.values(JSON.parse(await docker(["container", "inspect", "--format={{json .NetworkSettings.Networks}}", PROXY])) as Record<string, { IPAddress: string }>).map(({ IPAddress }) => IPAddress);
  const other = await docker(["container", "inspect", `--format={{(index .NetworkSettings.Networks "${nameOf(SPY)}").IPAddress}}`, nameOf(SPY)]);
  assert.equal(addresses.length, 3);
  const targets = [
    ...[...addresses, "workspace-proxy", "workspace-relay", PROXY, "host.docker.internal", "172.17.0.1"].flatMap((host) => [[host, 3129], [host, port]]),
    [other, 39100], [nameOf(SPY), 39100], ["workspace-proxy", 39100],
    ["workspace-proxy", 3128], // This one is allowed, which shows that the others are not refused for another reason
  ];
  const script = `
    const { connect } = require("node:net");
    Promise.all(${JSON.stringify(targets)}.map(([host, port]) => new Promise((resolve) => {
      const socket = connect({ host, port, timeout: 3000 });
      const end = (result) => { socket.destroy(); resolve(result ? host + ":" + port : null); };
      socket.on("connect", () => end(true)).on("error", () => end(false)).on("timeout", () => end(false));
    }))).then((open) => console.log(JSON.stringify(open.filter(Boolean))));`;
  const output = await new Container(nameOf(AGENT)).read(["node", "-e", script]);
  assert.deepEqual(JSON.parse(output!), ["workspace-proxy:3128"]);
});

test("does not start without a token", async () => {
  for (const token of ["", "1234", "change-me"]) {
    await assert.rejects(docker(["run", "--rm", `--env=RELAY_TOKEN=${token}`, BUILDER_IMAGE, "node", "--import=/opt/relay.mjs", "/opt/proxy.mjs"]), /RELAY_TOKEN must be/);
  }
});
