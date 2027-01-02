import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { OUTPUT_WINDOW } from "@dropslop/shared/limits";
import { splitInput, TerminalOutput } from "../src/terminal-output.ts";
import { gatewayUrl, WorkspaceSocket } from "../src/workspace-socket.ts";

/** A screen that shows what was written only when the test says so, like a real one. */
function createOutput() {
  const waiting: (() => void)[] = [];
  const screen = { text: "", confirmed: [] as number[], replays: [] as boolean[] };
  const output: TerminalOutput = new TerminalOutput(
    (data, onShown) => {
      waiting.push(() => {
        screen.text += typeof data === "string" ? data : Buffer.from(data).toString();
        screen.replays.push(output.isReplay);
        onShown?.();
      });
    },
    (offset) => screen.confirmed.push(offset),
  );
  const show = () => {
    for (const draw of waiting.splice(0)) draw();
  };
  const add = (offset: number, text: string) => output.add({ offset, data: Buffer.from(text).toString("base64") });
  return { output, screen, show, add };
}

test("knows which output is old, so that nobody answers it", () => {
  const { output, screen, show, add } = createOutput();
  output.attached(10);
  assert.ok(output.isReplay);
  add(0, "old one");
  add(7, "oldNEW"); // Printed partly before, and partly after the page connected
  show();
  assert.equal(screen.text, "old oneoldNEW");
  assert.deepEqual(screen.replays, [true, true, false]);
  assert.ok(!output.isReplay);
  assert.equal(output.next, 13);
  // Nothing to replay
  const empty = createOutput();
  empty.output.attached(0);
  assert.ok(!empty.output.isReplay);
});

test("continues after a lost connection, and says if something is missing", () => {
  const { output, screen, show, add } = createOutput();
  output.attached(0);
  add(0, "one ");
  show();
  output.attached(8);
  add(output.next!, "two ");
  show();
  assert.equal(screen.text, "one two ");
  add(1000, "three");
  show();
  assert.match(screen.text, /^one two .*Some output was skipped.*three$/s);
  assert.equal(output.next, 1005);
});

test("confirms output once it is on the screen, often enough to never stop the program", () => {
  const { output, screen, show, add } = createOutput();
  output.attached(0);
  const piece = "x".repeat(OUTPUT_WINDOW / 8);
  for (let i = 0; i < 8; i++) add(i * piece.length, piece);
  assert.deepEqual(screen.confirmed, [], "not before it is shown");
  show();
  assert.deepEqual(screen.confirmed, [2, 4, 6, 8].map((count) => count * piece.length));
});

test("splits long input between characters", () => {
  const text = `a${"😀".repeat(50)}\r\n`;
  const pieces = splitInput(text, 10);
  assert.equal(pieces.join(""), text);
  assert.ok(pieces.every((piece) => piece.length <= 10 && piece.isWellFormed()));
  assert.deepEqual(splitInput("", 10), []);
});

test("connects to the name that the page was opened with, because of its cookie", () => {
  const gateway = ["ws://127.0.0.1:4004", "ws://localhost:4004"];
  assert.equal(gatewayUrl(gateway, "localhost", "x"), "ws://localhost:4004/workspace-socket/x");
  assert.equal(gatewayUrl(gateway, "127.0.0.1", "x"), "ws://127.0.0.1:4004/workspace-socket/x");
  assert.equal(gatewayUrl(["wss://dash.example.com"], "dash.example.com", "x"), "wss://dash.example.com/workspace-socket/x");
});

/** Stands for the browser's own. */
class FakeSocket {
  static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
const browserSocket = globalThis.WebSocket;
beforeEach(() => {
  FakeSocket.all = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
});
afterEach(() => {
  globalThis.WebSocket = browserSocket;
  mock.timers.reset();
});

test("comes back after a lost connection, and waits longer each time", () => {
  const socket = new WorkspaceSocket("ws://x");
  const states: string[] = [];
  socket.onChange(() => states.push(socket.state));
  socket.open();
  assert.equal(socket.send({ channel: "files", type: "list", id: 1, path: "" }), false);
  FakeSocket.all[0]!.open();
  assert.equal(socket.send({ channel: "files", type: "list", id: 1, path: "" }), true);
  FakeSocket.all[0]!.close();
  assert.deepEqual(states, ["open", "lost"]);

  const waits: number[] = [];
  for (let attempt = 1; attempt <= 8; attempt++) {
    let waited = 0;
    while (FakeSocket.all.length === attempt) {
      mock.timers.tick(100);
      waited += 100;
    }
    waits.push(waited);
    FakeSocket.all.at(-1)!.close();
  }
  assert.ok(waits[0]! <= 700 && waits[3]! > 2000, `${waits}`);
  assert.ok(Math.max(...waits) <= 18_900, `${waits}`);

  socket.retry();
  assert.equal(FakeSocket.all.length, 10, "right away");
  socket.retry();
  assert.equal(FakeSocket.all.length, 10, "but not twice");
  FakeSocket.all.at(-1)!.open();
  mock.timers.tick(11_000);
  FakeSocket.all.at(-1)!.close();
  mock.timers.tick(700);
  assert.equal(FakeSocket.all.length, 11, "soon again, because the last one lasted");

  socket.close();
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 11, "not after the page is gone");
});
