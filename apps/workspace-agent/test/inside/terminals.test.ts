// Runs in a container. See ../agent.test.ts.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type AgentMessage, agentMessage, type ClientMessage, MAX_OUTPUT, MAX_TERMINALS, OUTPUT_WINDOW, parseMessage, type TerminalInfo } from "@dropslop/shared";
import { WebSocket } from "ws";
import { startAgent } from "../../src/server.ts";

const ROOT = "/workspace/repo";
const SIZE = { cols: 80, rows: 24 };
let agent: Awaited<ReturnType<typeof startAgent>>;

before(async () => {
  mkdirSync(ROOT, { recursive: true });
  agent = await startAgent({ root: ROOT, port: 0 });
});
after(() => agent.stop());

async function waitFor<T>(what: string, check: () => T | undefined | null | false, seconds = 15): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await sleep(10);
  }
  throw new Error(`Waited ${seconds} seconds for this: ${what}`);
}

/** Does what the page in a browser does. */
class Browser {
  readonly socket = new WebSocket(`ws://127.0.0.1:${agent.port}`);
  readonly answers: AgentMessage[] = [];
  terminals: TerminalInfo[] | undefined;
  acks = true;
  private readonly seen = new Map<string, { text: string; next: number; bytes: number; jumps: number }>();
  private id = 0;

  static async open() {
    const browser = new Browser();
    browser.socket.on("message", (data) => {
      const message = parseMessage(agentMessage, String(data));
      assert.ok(message, `not valid: ${String(data).slice(0, 200)}`);
      browser.receive(message);
    });
    await once(browser.socket, "open");
    await waitFor("the list of terminals", () => browser.terminals);
    return browser;
  }

  private receive(message: AgentMessage) {
    if (message.type === "terminals") this.terminals = message.terminals;
    else if (message.type === "output") {
      const seen = this.screen(message.terminal);
      const data = Buffer.from(message.data, "base64");
      if (seen.next !== message.offset && seen.bytes > 0) seen.jumps += 1;
      seen.next = message.offset + data.length;
      seen.bytes += data.length;
      // Large outputs would make the test itself slow.
      seen.text = (seen.text + data.toString("latin1")).slice(-400_000);
      if (this.acks) this.send({ channel: "terminal", type: "ack", terminal: message.terminal, offset: seen.next });
    } else this.answers.push(message);
  }

  screen(terminal: string) {
    let seen = this.seen.get(terminal);
    if (!seen) this.seen.set(terminal, (seen = { text: "", next: 0, bytes: 0, jumps: 0 }));
    return seen;
  }

  send(message: ClientMessage) {
    this.socket.send(JSON.stringify(message));
  }

  async start(): Promise<string> {
    const id = ++this.id;
    this.send({ channel: "terminal", type: "open", id, ...SIZE });
    const answer = await waitFor("an answer", () => this.answers.find((answer) => "id" in answer && answer.id === id));
    if (answer.type !== "opened") throw new Error("problem" in answer ? answer.problem : answer.type);
    this.attach(answer.terminal);
    return answer.terminal;
  }

  attach(terminal: string, after: number | null = null) {
    this.send({ channel: "terminal", type: "attach", terminal, ...SIZE, after });
  }

  type(terminal: string, data: string) {
    this.send({ channel: "terminal", type: "input", terminal, data });
  }

  /** Runs a command and returns what it printed. */
  async run(terminal: string, command: string, seconds?: number): Promise<string> {
    // The quotes tell what was typed from what was printed.
    const id = ++this.id;
    this.type(terminal, `echo be''gin-${id}; ${command}; echo e''nd-${id}\r`);
    const end = `end-${id}\r\n`;
    const { text } = await waitFor(command, () => this.screen(terminal).text.includes(end) && this.screen(terminal), seconds);
    return text.split(end)[0]!.split(`begin-${id}\r\n`).at(-1)!.replaceAll("\r\n", "\n");
  }

  async close(terminal: string) {
    this.send({ channel: "terminal", type: "close", terminal });
    await waitFor("it to be closed", () => !this.terminals?.some(({ id }) => id === terminal));
  }

  async leave() {
    this.socket.terminate();
    await once(this.socket, "close");
  }
}

test("runs several terminals with their own programs and sizes", async () => {
  const browser = await Browser.open();
  const [first, second] = [await browser.start(), await browser.start()];
  assert.equal(await browser.run(first, "echo $((6 * 7))"), "42\n");
  assert.equal(await browser.run(first, "pwd; id -u; tty | grep -c pts; echo $TERM"), `${ROOT}\n1000\n1\nxterm-256color\n`);
  assert.equal(await browser.run(second, "stty size"), "24 80\n");
  browser.send({ channel: "terminal", type: "resize", terminal: second, cols: 123, rows: 45 });
  assert.equal(await browser.run(second, "stty size"), "45 123\n");
  assert.equal(await browser.run(first, "stty size"), "24 80\n");
  await browser.run(first, "name=one");
  assert.equal(await browser.run(second, "echo [$name]"), "[]\n");
  assert.ok(!browser.screen(second).text.includes("name=one"));
  assert.deepEqual(browser.terminals?.map(({ number, exitCode }) => [number, exitCode]), [[1, null], [2, null]]);

  // Ctrl+C reaches the program, not the shell.
  browser.type(first, "sleep 100\r");
  await sleep(200);
  browser.type(first, "\x03");
  assert.equal(await browser.run(first, "echo still here"), "still here\n");
  for (const terminal of [first, second]) await browser.close(terminal);
  await browser.leave();
});

test("a terminal goes on without a browser, and a new one gets what it missed", async () => {
  const first = await Browser.open();
  const terminal = await first.start();
  const pid = await first.run(terminal, "echo $$");
  first.type(terminal, "for i in $(seq -w 1 60); do echo line-$i; sleep 0.05; done; echo all-done\r");
  await waitFor("some lines", () => first.screen(terminal).text.includes("line-15"));
  const seen = first.screen(terminal);
  await first.leave();
  await sleep(500);

  // A page that was loaded again knows nothing. A page that only lost its connection knows where it was.
  const reloaded = await Browser.open();
  assert.deepEqual(reloaded.terminals?.map(({ id, exitCode }) => [id, exitCode]), [[terminal, null]]);
  reloaded.attach(terminal);
  const returned = await Browser.open();
  returned.attach(terminal, seen.next);
  await waitFor("the last line", () => [reloaded, returned].every((browser) => /all-done\r\n.*\$ $/s.test(browser.screen(terminal).text)));

  const lines = (text: string) => [...text.matchAll(/line-(\d\d)\r\n/g)].map(([, number]) => Number(number));
  const all = Array.from({ length: 60 }, (_, i) => i + 1);
  assert.deepEqual(lines(reloaded.screen(terminal).text), all);
  assert.deepEqual(lines(seen.text + returned.screen(terminal).text), all, "nothing twice, nothing missing");
  assert.equal(await reloaded.run(terminal, "echo $$"), pid, "it is the same shell");
  await reloaded.close(terminal);
  await Promise.all([reloaded.leave(), returned.leave()]);
});

describe("with heavy output", () => {
  const megabytes = (count: number) => `head -c ${count}000000 /dev/zero | tr '\\0' 'x'`;

  test("a browser that keeps up gets all of it", async () => {
    const browser = await Browser.open();
    const terminal = await browser.start();
    await browser.run(terminal, megabytes(20), 40);
    const { bytes, jumps } = browser.screen(terminal);
    assert.ok(bytes >= 20_000_000, `${bytes}`);
    assert.equal(jumps, 0);
    await browser.close(terminal);
    await browser.leave();
  });

  test("a browser that does not read makes nothing pile up, and does not stop the program", async () => {
    const [stuck, other] = [await Browser.open(), await Browser.open()];
    stuck.acks = false;
    const terminal = await stuck.start();
    await waitFor("the prompt", () => stuck.screen(terminal).text.includes("$ "));
    const before = process.memoryUsage().rss;
    stuck.type(terminal, `${megabytes(60)}; touch finished\r`);
    await sleep(2000);
    assert.ok(stuck.screen(terminal).bytes < OUTPUT_WINDOW + MAX_OUTPUT, "only as much as it may have unconfirmed");
    // The others notice nothing.
    const quiet = await other.start();
    assert.equal(await other.run(quiet, "echo hello"), "hello\n");
    await waitFor("the program to finish", () => existsSync(`${ROOT}/finished`), 30);
    const grown = (process.memoryUsage().rss - before) / 1e6;
    assert.ok(grown < 60, `${grown} MB more for 60 MB of output`);

    // Once it reads again, it gets the end.
    stuck.acks = true;
    stuck.send({ channel: "terminal", type: "ack", terminal, offset: stuck.screen(terminal).next });
    assert.equal(await stuck.run(terminal, "echo back"), "back\n");
    assert.equal(stuck.screen(terminal).jumps > 0, true);
    for (const id of [terminal, quiet]) await stuck.close(id);
    await Promise.all([stuck.leave(), other.leave()]);
  });
});

test("keeps a terminal that has ended until it is closed", async () => {
  const browser = await Browser.open();
  const terminal = await browser.start();
  browser.type(terminal, "echo last words; exit 3\r");
  await waitFor("the exit code", () => browser.terminals?.some(({ id, exitCode }) => id === terminal && exitCode === 3));
  const later = await Browser.open();
  later.attach(terminal);
  await waitFor("its output", () => later.screen(terminal).text.includes("last words"));
  await later.close(terminal);
  assert.deepEqual(browser.terminals, []);
  await Promise.all([browser.leave(), later.leave()]);
});

test("closing a terminal ends its programs, even if they do not want to", async () => {
  const browser = await Browser.open();
  const terminal = await browser.start();
  const shell = Number(await browser.run(terminal, "echo $$"));
  browser.type(terminal, "trap '' HUP TERM INT; echo $$ > pid; while true; do sleep 0.1; done\r");
  await sleep(300);
  await browser.close(terminal);
  const isRunning = () => {
    try {
      return !/\(zombie\)/.test(readFileSync(`/proc/${shell}/status`, "utf8"));
    } catch {
      return false;
    }
  };
  await waitFor("it to end", () => !isRunning(), 5);
  await browser.leave();
});

test("limits the number of terminals", async () => {
  const browser = await Browser.open();
  for (let i = 0; i < MAX_TERMINALS; i++) await browser.start();
  await assert.rejects(browser.start(), /too-many/);
  for (const { id } of [...browser.terminals!]) await browser.close(id);
  await browser.leave();
});

test("does files on the same connection, in order", async () => {
  const browser = await Browser.open();
  const content = Buffer.from("héllo").toString("base64");
  const files = { channel: "files" } as const;
  browser.send({ ...files, type: "watch", id: 1, path: "" });
  browser.send({ ...files, type: "write", id: 2, path: "x/y.txt", content });
  browser.send({ ...files, type: "rename", id: 3, path: "x/y.txt", to: "x/z.txt" });
  browser.send({ ...files, type: "read", id: 4, path: "x/z.txt" });
  browser.send({ ...files, type: "list", id: 5, path: "x" });
  browser.send({ ...files, type: "read", id: 6, path: "../secret" });
  for (let id = 100; id < 200; id++) browser.send({ ...files, type: "read", id, path: "x/z.txt" });
  browser.send({ ...files, type: "delete", id: 7, path: "x" });
  await waitFor("the last answer", () => browser.answers.find((answer) => "id" in answer && answer.id === 7));
  const answers = browser.answers.filter((answer) => answer.channel === "files");
  assert.deepEqual(answers.map(({ id }) => id), [1, 2, 3, 4, 5, 6, ...Array.from({ length: 100 }, (_, i) => 100 + i), 7]);
  assert.deepEqual(answers.slice(0, 6), [
    { ...files, type: "done", id: 1 },
    { ...files, type: "done", id: 2 },
    { ...files, type: "done", id: 3 },
    { ...files, type: "content", id: 4, content },
    { ...files, type: "listed", id: 5, entries: [{ name: "z.txt", type: "file", size: 6 }], truncated: false },
    { ...files, type: "failed", id: 6, problem: "not-allowed" },
  ]);
  const change = await waitFor("the change", () => browser.answers.find(({ type }) => type === "changed"));
  assert.deepEqual(change, { channel: "events", type: "changed", path: "", names: ["x"] });
  await browser.leave();
});

test("ends a connection that sends anything else", async () => {
  const bystander = await Browser.open();
  for (const text of ["", "{", "null", "[]", '{"channel":"terminal"}', '{"channel":"events","type":"terminals","terminals":[]}', '{"channel":"files","type":"list","id":1,"path":"","extra":1}', "x".repeat(4_000_000)]) {
    const browser = await Browser.open();
    browser.socket.on("error", () => {});
    browser.socket.send(text);
    await once(browser.socket, "close");
  }
  const browser = await Browser.open();
  browser.socket.send(Buffer.from('{"channel":"files","type":"list","id":1,"path":""}'), { binary: true });
  await once(browser.socket, "close");
  const terminal = await bystander.start();
  assert.equal(await bystander.run(terminal, "echo fine"), "fine\n");
  await bystander.close(terminal);
  await bystander.leave();
});
