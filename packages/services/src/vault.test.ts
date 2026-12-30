import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { createVault } from "./vault.ts";

const key = () => randomBytes(32).toString("base64");

test("encrypts values so that only the same key and context can read them", () => {
  const secret = key();
  const vault = createVault(secret);
  const encrypted = vault.encrypt("pässword\nline 2", "project-a:TOKEN");
  assert.equal(createVault(secret).decrypt(encrypted, "project-a:TOKEN"), "pässword\nline 2");
  assert.ok(!encrypted.includes(Buffer.from("pässword").toString("base64").slice(0, 8)));
  assert.notEqual(encrypted, vault.encrypt("pässword\nline 2", "project-a:TOKEN"), "never the same twice");
  assert.throws(() => vault.decrypt(encrypted, "project-b:TOKEN"));
  assert.throws(() => createVault(key()).decrypt(encrypted, "project-a:TOKEN"));
});

test("notices any change to an encrypted value", () => {
  const vault = createVault(key());
  const parts = vault.encrypt("a secret value", "x").split(".");
  for (const index of [1, 2, 3]) {
    const bytes = Buffer.from(parts[index]!, "base64");
    bytes[0]! ^= 1;
    const changed = parts.with(index, bytes.toString("base64")).join(".");
    assert.throws(() => vault.decrypt(changed, "x"), `part ${index}`);
  }
  const shortTag = parts.with(2, Buffer.from(parts[2]!, "base64").subarray(0, 4).toString("base64")).join(".");
  assert.throws(() => vault.decrypt(shortTag, "x"));
});
