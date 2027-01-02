import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSecurityPolicy, refuse } from "../src/guard.ts";
import { cookieOptions, sessionCookie } from "../src/session-cookie.ts";

const local = { dashboard: new URL("http://127.0.0.1:3000"), isPublic: false };
const live = { dashboard: new URL("https://dash.example.com"), isPublic: true };
const read = (host: string | null, path = "/") => ({ method: "GET", path, host, origin: null });
const write = (host: string, origin: string | null) => ({ method: "POST", path: "/", host, origin });

test("only answers to its own address", () => {
  for (const host of ["127.0.0.1:3000", "localhost:3000", "LOCALHOST:3000"]) assert.equal(refuse(read(host), local), null, host);
  for (const host of ["evil.example", "evil.example:3000", "127.0.0.1:4002", "x.localhost:3000", "", null]) {
    assert.equal(refuse(read(host), local), 421, String(host));
  }
  assert.equal(refuse(read("dash.example.com"), live), null);
  assert.equal(refuse(read("127.0.0.1:3000"), live), 421);
  assert.equal(refuse(read("127.0.0.1:3000", "/health"), live), null);
  assert.equal(refuse(read("evil.example", "/health"), live), 421);
});

test("only accepts changes from its own pages", () => {
  assert.equal(refuse(write("127.0.0.1:3000", "http://127.0.0.1:3000"), local), null);
  assert.equal(refuse(write("localhost:3000", "http://localhost:3000"), local), null);
  assert.equal(refuse(write("dash.example.com", "https://dash.example.com"), live), null);
  for (const origin of [null, "null", "http://evil.example", "http://site.localhost:4002", "http://localhost:3000"]) {
    assert.equal(refuse(write("127.0.0.1:3000", origin), local), 403, String(origin));
  }
  assert.equal(refuse(write("dash.example.com", "http://dash.example.com"), live), 403);
  assert.equal(refuse({ ...write("dash.example.com", "https://site.example.net"), method: "DELETE" }, live), 403);
});

test("only frames deployed sites, and nobody frames the dashboard", () => {
  const policy = contentSecurityPolicy("abc", new URL("https://example.net"), ["wss://dash.example.com"], false);
  assert.match(policy, /frame-src https:\/\/\*\.example\.net;/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /script-src 'self' 'nonce-abc' 'strict-dynamic';/);
  assert.match(policy, /connect-src 'self' wss:\/\/dash\.example\.com;/);
});

test("protects the session cookie", () => {
  assert.equal(sessionCookie(live), "__Host-dropslop_session");
  assert.deepEqual(cookieOptions(live), { httpOnly: true, secure: true, sameSite: "lax", path: "/" });
});
