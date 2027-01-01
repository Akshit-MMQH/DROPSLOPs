import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// What the proxy refuses is tested from inside a build container, by the probe in pipeline.test.ts.
const PORT = 43_128;
const SHARED_PORT = 43_129;
const startProxy = (env: Record<string, string>) =>
  spawn(process.execPath, [fileURLToPath(new URL("../../../docker/builder/proxy.mjs", import.meta.url))], {
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
const proxies = [
  startProxy({ PROXY_PORT: String(PORT) }),
  startProxy({ PROXY_PORT: String(SHARED_PORT), PROXY_MAX_PER_CLIENT: "20" }), // As for workspaces
];
const sockets: Socket[] = [];

function open(port = PORT, host = "127.0.0.1") {
  const socket = connect(port, host);
  sockets.push(socket);
  const state = { closed: false, socket };
  socket.on("error", () => {});
  socket.on("close", () => (state.closed = true));
  return state;
}

async function waitForProxy(port: number) {
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    const attempt = open(port);
    await sleep(50);
    if (!attempt.closed) return attempt.socket.destroy();
  }
  throw new Error("The proxy did not start");
}

before(() => Promise.all([waitForProxy(PORT), waitForProxy(SHARED_PORT)]));
after(() => {
  for (const socket of sockets) socket.destroy();
  for (const proxy of proxies) proxy.kill();
});

test("limits connections, and accepts new ones when others close", async () => {
  await sleep(100);
  const all = Array.from({ length: 300 }, () => open());
  await sleep(1000);
  const alive = all.filter(({ closed }) => !closed);
  assert.equal(alive.length, 256);
  for (const { socket } of alive.slice(0, 10)) socket.destroy();
  await sleep(200);
  const next = open();
  await sleep(300);
  assert.equal(next.closed, false);
});

test("does not let one client take the connections of the others", async () => {
  await sleep(100);
  const greedy = Array.from({ length: 50 }, () => open(SHARED_PORT));
  await sleep(500);
  const alive = greedy.filter(({ closed }) => !closed);
  assert.equal(alive.length, 20);
  const other = open(SHARED_PORT, "::1");
  await sleep(300);
  assert.equal(other.closed, false, "another address still gets through");

  alive[0]!.socket.destroy();
  await sleep(200);
  const next = open(SHARED_PORT);
  await sleep(300);
  assert.equal(next.closed, false, "a closed connection makes room");
});
