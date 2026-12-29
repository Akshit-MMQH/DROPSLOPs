import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { followLog } from "../src/follow-log.ts";

class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = 1;
  url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  emit(type: string, data: unknown = {}) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

mock.timers.enable({ apis: ["setTimeout"] });
beforeEach(() => {
  FakeEventSource.all = [];
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
});

let stop = () => {};
afterEach(() => stop());

function start() {
  const seen: number[] = [];
  const ends: string[] = [];
  stop = followLog("/log", {
    onLine: (line) => seen.push(line.seq),
    onStatus: () => {},
    onEnd: (end) => ends.push(end.status),
    onConnection: () => {},
  });
  return { seen, ends, current: () => FakeEventSource.all.at(-1)! };
}

test("reconnects from the last line when the connection goes silent", () => {
  const { seen, current } = start();
  assert.equal(current().url, "/log?after=0");
  const first = current();
  first.emit("line", { seq: 1 });
  first.emit("line", { seq: 2 });
  mock.timers.tick(14_000);
  first.emit("ping");
  mock.timers.tick(14_000);
  assert.equal(FakeEventSource.all.length, 1, "a ping keeps the connection");
  mock.timers.tick(1000);
  assert.equal(FakeEventSource.all.length, 2);
  assert.equal(first.readyState, 2, "the old connection is closed");
  assert.equal(current().url, "/log?after=2");
  current().emit("line", { seq: 2 });
  current().emit("line", { seq: 3 });
  assert.deepEqual(seen, [1, 2, 3], "a repeated line is ignored");
});

test("reconnects after an error response, which EventSource gives up on", () => {
  const { current } = start();
  current().emit("line", { seq: 1 });
  current().emit("error");
  mock.timers.tick(1000);
  assert.equal(FakeEventSource.all.length, 1, "leaves an ordinary reconnection to the browser");
  current().readyState = 2;
  current().emit("error");
  mock.timers.tick(1000);
  assert.equal(current().url, "/log?after=1");
});

test("stops when the log ends", () => {
  const { ends, current } = start();
  current().emit("end", { status: "ready" });
  mock.timers.tick(60_000);
  assert.deepEqual(ends, ["ready"]);
  assert.equal(FakeEventSource.all.length, 1);
});
