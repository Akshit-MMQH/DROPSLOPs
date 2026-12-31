import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compare,
  durationOf,
  extentOf,
  formatChange,
  formatClock,
  formatDuration,
  readTrace,
  stageAt,
  ticks,
  visibleSegments,
} from "../src/timeline.ts";

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const stage = (start: number, end?: number) => ({
  startedAt: at(start),
  ...(end !== undefined && { finishedAt: at(end) }),
});

test("measures from the first stage and keeps gaps between stages", () => {
  const trace = readTrace({ build: stage(20, 24), clone: stage(10, 12), install: stage(12.5, 20) })!;
  assert.deepEqual(trace.segments, [
    { stage: "clone", start: 0, end: 2 },
    { stage: "install", start: 2.5, end: 10 },
    { stage: "build", start: 10, end: 14 },
  ]);
  assert.equal(trace.total, 14);
  assert.equal(stageAt(trace, 5), "install");
});

test("does not invent times that were not recorded", () => {
  assert.equal(readTrace({}), null);
  const trace = readTrace({ clone: stage(0, 2), install: stage(2) })!;
  assert.equal(trace.total, null);
  assert.equal(durationOf(trace, "install"), null);
  assert.equal(durationOf(trace, "activate"), null);
});

test("knows how far a deployment got", () => {
  const stageTimings = { clone: stage(0, 2), install: stage(3) };
  assert.equal(extentOf({ status: "building", stageTimings }, Date.parse(at(9))), 9);
  assert.equal(extentOf({ status: "failed", stageTimings }, Date.parse(at(9))), 3, "the last time that was recorded");
  assert.equal(extentOf({ status: "ready", stageTimings: { clone: stage(0, 2) } }, 0), 2);
  assert.equal(extentOf({ status: "queued", stageTimings: {} }, 0), null);
});

test("shows only what had happened at a moment of the replay", () => {
  const trace = readTrace({ clone: stage(0, 2), install: stage(3, 10) })!;
  assert.deepEqual(visibleSegments(trace, 2.5), [{ stage: "clone", start: 0, end: 2 }]);
  assert.deepEqual(visibleSegments(trace, 4)[1], { stage: "install", start: 3, end: 4 });
});

test("compares only the stages that both deployments have", () => {
  const before = readTrace({ clone: stage(0, 2), install: stage(2, 5) });
  const now = readTrace({ clone: stage(0, 1), install: stage(1, 8), activate: stage(8, 9) });
  assert.deepEqual(compare(now, before), { seconds: 3, slowest: { stage: "install", seconds: 4 } });
  assert.equal(compare(now, null), null);
  assert.equal(compare(before, before)?.slowest, null);
});

test("formats durations and ruler marks", () => {
  assert.deepEqual([0.052, 7.34, 59.97, 125].map(formatDuration), ["52ms", "7.3s", "1m 00s", "2m 05s"]);
  assert.deepEqual([0.9, 59.97, 125.5].map(formatClock), ["0s", "59s", "2m 05s"]);
  assert.deepEqual([3.4, -1.1, 0.04].map(formatChange), ["+3.4s slower", "−1.1s faster", "Same"]);
  assert.deepEqual(ticks(16, 8), [2, 4, 6, 8, 10, 12, 14]);
});
