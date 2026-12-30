import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// What the proxy refuses is tested from inside a build container, by the probe in pipeline.test.ts.
const PORT = 43_128;
const proxy = spawn(process.execPath, [fileURLToPath(new URL("../../../docker/builder/proxy.mjs", import.meta.url))], {
  env: { ...process.env, PROXY_PORT: String(PORT) },
  stdio: "inherit",
});
const sockets: Socket[] = [];

function open() {
  const socket = connect(PORT, "127.0.0.1");
  sockets.push(socket);
  const state = { closed: false, socket };
  socket.on("error", () => {});
  socket.on("close", () => (state.closed = true));
  return state;
}

before(async () => {
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    const attempt = open();
    await sleep(50);
    if (!attempt.closed) return attempt.socket.destroy();
  }
  throw new Error("The proxy did not start");
});
after(() => {
  for (const socket of sockets) socket.destroy();
  proxy.kill();
});

test("limits connections, and accepts new ones when others close", async () => {
  await sleep(100);
  const all = Array.from({ length: 300 }, open);
  await sleep(1000);
  const alive = all.filter(({ closed }) => !closed);
  assert.equal(alive.length, 256);
  for (const { socket } of alive.slice(0, 10)) socket.destroy();
  await sleep(200);
  const next = open();
  await sleep(300);
  assert.equal(next.closed, false);
});
