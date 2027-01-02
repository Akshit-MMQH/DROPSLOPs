import assert from "node:assert/strict";
import { test } from "node:test";
import { dashboardHosts, gatewayOrigins } from "./dashboard.ts";
import { agentMessage, clientMessage, MAX_FILE_BYTES, MAX_INPUT, MAX_MESSAGE_BYTES, MAX_OUTPUT, parseMessage } from "./messages.ts";

const terminal = "0123456789abcdef";
const fromBrowser = (value: unknown) => parseMessage(clientMessage, JSON.stringify(value));
const fromAgent = (value: unknown) => parseMessage(agentMessage, JSON.stringify(value));

test("accepts every message as it is", () => {
  const size = { cols: 80, rows: 24 };
  for (const message of [
    ...["list", "read", "delete", "watch", "unwatch"].map((type) => ({ channel: "files", type, id: 1, path: "a/b" })),
    { channel: "files", type: "write", id: 1, path: "a", content: "" },
    { channel: "files", type: "rename", id: 1, path: "a", to: "b" },
    { channel: "terminal", type: "open", id: 0, ...size },
    { channel: "terminal", type: "attach", terminal, ...size, after: null },
    { channel: "terminal", type: "attach", terminal, ...size, after: 5e12 },
    { channel: "terminal", type: "detach", terminal },
    { channel: "terminal", type: "input", terminal, data: "\x03\r✓" },
    { channel: "terminal", type: "resize", terminal, ...size },
    { channel: "terminal", type: "ack", terminal, offset: 0 },
    { channel: "terminal", type: "close", terminal },
  ]) assert.deepEqual(fromBrowser(message), message);
  for (const message of [
    { channel: "files", type: "listed", id: 1, entries: [{ name: "a", type: "link", size: 0 }], truncated: false },
    { channel: "files", type: "content", id: 1, content: "aGk=" },
    { channel: "files", type: "done", id: 1 },
    { channel: "files", type: "failed", id: 1, problem: "not-allowed" },
    { channel: "terminal", type: "opened", id: 1, terminal },
    { channel: "terminal", type: "failed", id: 1, problem: "too-many" },
    { channel: "terminal", type: "attached", terminal, live: 12 },
    { channel: "terminal", type: "output", terminal, offset: 0, data: "aGk=" },
    { channel: "events", type: "terminals", terminals: [{ id: terminal, number: 1, exitCode: -1 }, { id: terminal, number: 2, exitCode: null }] },
    { channel: "events", type: "changed", path: "", names: null },
    { channel: "events", type: "gone", path: "a" },
  ]) assert.deepEqual(fromAgent(message), message);
});

test("refuses everything else", () => {
  const list = { channel: "files", type: "list", id: 1, path: "" };
  const input = { channel: "terminal", type: "input", terminal, data: "x" };
  for (const message of [
    null, 1, "list", [], {}, [list], { ...list, extra: 1 }, { ...list, channel: "terminal" }, { ...list, channel: "events" }, { ...list, id: -1 }, { ...list, id: 1.5 },
    { ...list, id: "1" }, { ...list, path: null }, { ...list, path: "a\0b" }, { ...list, path: "a".repeat(5000) }, { ...list, type: "toString" }, { ...list, type: "done" },
    { channel: "files", type: "write", id: 1, path: "a", content: "not base64!" },
    { channel: "files", type: "write", id: 1, path: "a", content: Buffer.alloc(MAX_FILE_BYTES + 3).toString("base64") },
    { ...input, data: "" }, { ...input, data: "x".repeat(MAX_INPUT + 1) }, { ...input, terminal: "../../etc/passwd" }, { ...input, terminal: terminal.toUpperCase() },
    { channel: "terminal", type: "resize", terminal, cols: 1e6, rows: 24 }, { channel: "terminal", type: "resize", terminal, cols: 0, rows: 24 },
  ]) assert.equal(fromBrowser(message), null, JSON.stringify(message).slice(0, 100));
  for (const text of ["", "{", "undefined", '{"channel":"files"', JSON.stringify(list) + "x"]) assert.equal(parseMessage(clientMessage, text), null);

  const output = { channel: "terminal", type: "output", terminal, offset: 0, data: "aGk=" };
  for (const message of [
    input, list, { ...output, html: "<script>" }, { ...output, data: Buffer.alloc(MAX_OUTPUT + 3).toString("base64") }, { ...output, offset: Number.MAX_SAFE_INTEGER * 4 },
    { channel: "events", type: "terminals", terminals: Array.from({ length: 9 }, () => ({ id: terminal, number: 1, exitCode: null })) },
    { channel: "files", type: "failed", id: 1, problem: "any text an agent wants to show" },
  ]) assert.equal(fromAgent(message), null, JSON.stringify(message).slice(0, 100));
  // JSON can carry keys that mean something to JavaScript.
  assert.equal(parseMessage(clientMessage, '{"channel":"files","type":"list","id":1,"path":"","__proto__":{"admin":true}}'), null);
});

test("the largest file fits into a message", () => {
  const content = Buffer.alloc(MAX_FILE_BYTES, 255).toString("base64");
  const message = { channel: "files", type: "write", id: 1, path: "é".repeat(4096), content };
  assert.ok(fromBrowser(message));
  assert.ok(Buffer.byteLength(JSON.stringify(message)) < MAX_MESSAGE_BYTES);
});

test("the gateway has the name of the dashboard", () => {
  const local = { dashboard: new URL("http://127.0.0.1:3000"), isPublic: false };
  assert.deepEqual(dashboardHosts(local), ["127.0.0.1:3000", "localhost:3000"]);
  assert.deepEqual(gatewayOrigins(local, 4004), ["ws://127.0.0.1:4004", "ws://localhost:4004"]);
  const live = { dashboard: new URL("https://dash.example.com"), isPublic: true };
  assert.deepEqual(dashboardHosts(live), ["dash.example.com"]);
  assert.deepEqual(gatewayOrigins(live, 4004), ["wss://dash.example.com"]);
});
