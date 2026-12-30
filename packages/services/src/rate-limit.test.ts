import assert from "node:assert/strict";
import { test } from "node:test";
import { clientKey, RateLimiter, Slots } from "./rate-limit.ts";

test("allows a burst, then refills over time, for each key", () => {
  const limiter = new RateLimiter(3, 60);
  assert.deepEqual([1, 2, 3, 4].map(() => limiter.take("a", 0)), [0, 0, 0, 20]);
  assert.equal(limiter.take("b", 0), 0, "another key is not affected");
  assert.equal(limiter.take("a", 19_000), 1);
  assert.equal(limiter.take("a", 20_000), 0);
  assert.ok(limiter.take("a", 20_000) > 0);
  assert.equal(limiter.take("a", 10_000), 20, "a clock that goes back gives nothing extra");
});

test("limits what goes on at the same time", () => {
  const slots = new Slots(2, 3);
  const first = slots.take("a")!;
  assert.ok(slots.take("a"));
  assert.equal(slots.take("a"), null, "per key");
  assert.ok(slots.take("b"));
  assert.equal(slots.take("c"), null, "in total");
  first();
  first(); // A second call must not free another slot
  assert.ok(slots.take("c"));
  assert.equal(slots.take("d"), null);
});

test("tells visitors apart", () => {
  assert.equal(clientKey("127.0.0.1", "203.0.113.9", true), "203.0.113.9");
  assert.equal(clientKey("127.0.0.1", "203.0.113.9", false), "127.0.0.1", "the header is only trusted behind Cloudflare");
  assert.equal(clientKey("127.0.0.1", undefined, true), "127.0.0.1");
  const network = clientKey("2001:db8:0:1::5", null, false);
  assert.equal(network, "2001:db8:0:1::/64");
  assert.equal(clientKey("2001:0db8:0000:0001:ffff:1:2:3", null, false), network, "the same network");
  assert.notEqual(clientKey("2001:db8:0:2::5", null, false), network);
  assert.equal(clientKey("::1", null, false), "0:0:0:0::/64");
});
