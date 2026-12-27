import assert from "node:assert/strict";
import { test } from "node:test";
import { createRedactor } from "./redact.ts";

test("masks known secrets, also when encoded", () => {
  const secret = 'p@ss"word/123';
  const redact = createRedactor([secret, "first-line-secret\nsecond-line-secret", "short"]);
  for (const form of [
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret),
    Buffer.from(secret).toString("base64"),
    "second-line-secret",
  ]) {
    assert.match(redact(`a ${form} b`), /^a "?\[REDACTED\](==?)?"? b$/, form);
  }
  assert.equal(redact("a short word"), "a short word");
});

test("masks well-known token formats", () => {
  const redact = createRedactor([]);
  // Put together here so that secret scanners do not flag this file.
  for (const token of [`ghp_${"a1".repeat(18)}`, `npm_${"b2".repeat(18)}`, `AKIA${"C3".repeat(8)}`]) {
    assert.equal(redact(`token ${token}.`), "token [REDACTED].");
  }
  assert.equal(redact("git clone https://me:hunter2@example.com/x"), "git clone https://me:[REDACTED]@example.com/x");
  assert.equal(redact("Authorization: Bearer abc.def"), "Authorization: Bearer [REDACTED]");
  const ordinary = "dist/assets/index-CU4r9I34.css 0.77 kB, see https://vite.dev:443/guide @ 10:30";
  assert.equal(redact(ordinary), ordinary);
});
