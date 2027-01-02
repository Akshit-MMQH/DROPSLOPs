import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { type AgentMessage, KEPT_OUTPUT, MAX_OUTPUT, OUTPUT_WINDOW } from "@dropslop/shared";
import { type Pty, Recent, Terminal, type Viewer } from "../src/terminal.ts";

const SIZE = { cols: 80, rows: 24 };
const KB = 1024;

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "setImmediate"] }));
afterEach(() => mock.timers.reset());

/** A program that prints whenever the test says so. */
function start() {
  let print: (data: Buffer) => void = () => {};
  let exit: (event: { exitCode: number }) => void = () => {};
  const calls: string[] = [];
  const pty: Pty = {
    write: (data) => calls.push(`write ${data}`),
    resize: (cols, rows) => calls.push(`resize ${cols}x${rows}`),
    pause: () => calls.push("pause"),
    resume: () => calls.push("resume"),
    kill: (signal) => calls.push(signal),
    onData: (listener) => (print = listener),
    onExit: (listener) => (exit = listener),
  };
  const terminal = new Terminal("0".repeat(16), 1, pty, () => {});
  const isPaused = () => calls.filter((call) => call === "pause").length > calls.filter((call) => call === "resume").length;
  return {
    terminal,
    calls,
    isPaused,
    exit: (exitCode: number) => exit({ exitCode }),
    print(data: string | Buffer) {
      print(Buffer.from(data));
      mock.timers.tick(0); // For setImmediate
    },
    /** Prints without letting any time pass. */
    printNow: (data: string | Buffer) => print(Buffer.from(data)),
  };
}

/** A browser that keeps what it gets. */
function look(terminal: Terminal, { full = false } = {}) {
  const messages: AgentMessage[] = [];
  const viewer = { send: (message: AgentMessage) => void messages.push(message), isFull: () => viewer.full, full };
  const outputs = () => messages.filter((message) => message.type === "output");
  return Object.assign(viewer, {
    messages,
    outputs,
    text: () => outputs().map(({ data }) => Buffer.from(data, "base64").toString()).join(""),
    /** Everything that it got but did not confirm. */
    received: () => outputs().reduce((sum, { data }) => sum + Buffer.from(data, "base64").length, 0),
    end: () => {
      const last = outputs().at(-1);
      return last ? last.offset + Buffer.from(last.data, "base64").length : 0;
    },
    ackAll() {
      for (let before = -1; before !== this.end(); ) {
        before = this.end();
        terminal.ack(viewer as Viewer, before);
      }
    },
  });
}

test("keeps exactly the last bytes, however they arrive", () => {
  const recent = new Recent(100);
  let all = Buffer.alloc(0);
  for (let i = 0; i < 2000; i++) {
    const data = Buffer.from(Array.from({ length: (i * 37) % 130 }, (_, at) => (i * 7 + at) % 256));
    recent.add(data);
    all = Buffer.concat([all, data]);
    assert.equal(recent.end, all.length);
    assert.equal(recent.start, Math.max(0, all.length - 100));
    const parts: Buffer[] = [];
    for (let at = recent.start; at < recent.end; at += parts.at(-1)!.length) parts.push(Buffer.from(recent.read(at, 33)));
    assert.deepEqual(Buffer.concat(parts), all.subarray(-100));
  }
});

test("shows a new browser what was printed before, and then what follows", () => {
  const { terminal, print, calls } = start();
  print("before\n");
  const browser = look(terminal);
  terminal.attach(browser, { cols: 100, rows: 30 }, null);
  print("after\n");
  assert.deepEqual(browser.messages[0], { channel: "terminal", type: "attached", terminal: terminal.id, live: 7 });
  assert.equal(browser.text(), "before\nafter\n");
  assert.deepEqual(calls, ["resize 100x30"]);
});

test("a browser that comes back continues where it was", () => {
  const { terminal, print } = start();
  const first = look(terminal);
  terminal.attach(first, SIZE, null);
  print("one ");
  terminal.detach(first);
  print("two ");
  const second = look(terminal);
  terminal.attach(second, SIZE, first.end());
  print("three");
  assert.equal(first.text(), "one ");
  assert.equal(second.text(), "two three");
  // Positions that cannot be right start from the beginning.
  const third = look(terminal);
  terminal.attach(third, SIZE, 1e9);
  assert.equal(third.text(), "one two three");
});

test("starts with a whole line if the beginning is gone", () => {
  const { terminal, print } = start();
  for (let line = 0; line < 40_000; line++) print(`this is line ${line}\n`);
  const browser = look(terminal);
  terminal.attach(browser, SIZE, null);
  browser.ackAll();
  assert.match(browser.text(), /^this is line \d+\n/);
  assert.match(browser.text(), /this is line 39999\n$/);
  assert.ok(browser.outputs()[0]!.offset > 0);
  assert.ok(browser.received() > KEPT_OUTPUT - 100);
});

test("sends a browser only so much before it confirms some of it", () => {
  const { terminal, printNow } = start();
  const browser = look(terminal);
  terminal.attach(browser, SIZE, null);
  printNow(Buffer.alloc(200 * KB));
  mock.timers.tick(0);
  assert.ok(browser.received() >= OUTPUT_WINDOW && browser.received() < OUTPUT_WINDOW + MAX_OUTPUT);
  for (const { data } of browser.outputs()) assert.ok(Buffer.from(data, "base64").length <= MAX_OUTPUT);

  const before = browser.received();
  terminal.ack(browser, 50 * KB);
  assert.ok(browser.received() > before);
  // Confirming something it cannot have seen does not open the gates.
  const stopped = browser.received();
  terminal.ack(browser, 1e9);
  terminal.ack(browser, 0);
  assert.equal(browser.received(), stopped);
});

test("sends nothing to a browser whose connection is full", () => {
  const { terminal, print } = start();
  const browser = look(terminal, { full: true });
  terminal.attach(browser, SIZE, null);
  print("hello");
  assert.equal(browser.text(), "");
  browser.full = false;
  terminal.pump(browser);
  assert.equal(browser.text(), "hello");
});

test("a fast program waits for the fastest browser, so that it misses nothing", () => {
  const { terminal, printNow, isPaused } = start();
  const fast = look(terminal);
  const slow = look(terminal);
  terminal.attach(fast, SIZE, null);
  terminal.attach(slow, SIZE, null);
  let printed = 0;
  for (let round = 0; round < 200; round++) {
    // Like a real program, it prints until it is paused.
    while (!isPaused()) {
      printNow(Buffer.alloc(10 * KB, "x"));
      printed += 10 * KB;
      mock.timers.tick(0);
    }
    fast.ackAll();
    assert.ok(!isPaused(), "continues once the fastest one has caught up");
  }
  assert.ok(printed > 20 * KEPT_OUTPUT);
  assert.equal(fast.received(), printed, "the fast one got everything");
  assert.ok(slow.received() < OUTPUT_WINDOW + MAX_OUTPUT, "the slow one got no more than it could confirm");

  // The slow one skips what is gone, and then gets the end.
  slow.ackAll();
  const [jump] = slow.outputs().filter(({ offset }, at, all) => at > 0 && offset !== all[at - 1]!.offset + Buffer.from(all[at - 1]!.data, "base64").length);
  assert.ok(jump);
  assert.equal(slow.end(), printed);
});

test("a browser that shows nothing any more does not stop the program for long", () => {
  const { terminal, printNow, isPaused } = start();
  const browser = look(terminal);
  terminal.attach(browser, SIZE, null);
  while (!isPaused()) printNow(Buffer.alloc(10 * KB));
  mock.timers.tick(4000);
  assert.ok(isPaused());
  mock.timers.tick(1100);
  assert.ok(!isPaused());
  for (let i = 0; i < 200; i++) printNow(Buffer.alloc(10 * KB));
  assert.ok(!isPaused(), "it is not waited for again");
  terminal.ack(browser, browser.end());
  assert.ok(isPaused(), "unless it comes back to life");
});

test("nobody has to be looking", () => {
  const { terminal, printNow, isPaused } = start();
  const browser = look(terminal);
  terminal.attach(browser, SIZE, null);
  while (!isPaused()) printNow(Buffer.alloc(10 * KB));
  terminal.detach(browser);
  assert.ok(!isPaused());
  for (let i = 0; i < 200; i++) printNow(Buffer.alloc(10 * KB));
  assert.ok(!isPaused());
});

test("does nothing to a program that has ended", () => {
  const { terminal, calls, exit } = start();
  exit(3);
  terminal.attach(look(terminal), SIZE, null);
  terminal.input("x");
  terminal.resize(SIZE);
  terminal.close();
  mock.timers.tick(10_000);
  assert.deepEqual([terminal.exitCode, calls], [3, []]);
});

test("ends a program that ignores that its terminal was closed", () => {
  const { terminal, calls } = start();
  terminal.close();
  assert.deepEqual(calls, ["SIGHUP"]);
  mock.timers.tick(2000);
  assert.deepEqual(calls, ["SIGHUP", "SIGKILL"]);
});
