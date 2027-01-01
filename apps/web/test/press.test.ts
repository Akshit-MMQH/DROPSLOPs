import assert from "node:assert/strict";
import { test } from "node:test";
import { apart, describeUnit, layOut, NEVER, unitFor } from "../src/press/layout.ts";
import type { Trace } from "../src/timeline.ts";

const trace: Trace = {
  origin: 0,
  segments: [
    { stage: "clone", start: 0, end: 3 },
    { stage: "install", start: 3.2, end: 15.2 },
    { stage: "build", start: 15.2, end: 19.2 },
    { stage: "upload", start: 19.2, end: 20 },
    { stage: "activate", start: 20, end: 20.004 },
  ],
  total: 20.004,
};

test("one cube stands for the same time in every stage", () => {
  const block = layOut(trace, trace.total!);
  assert.equal(block.unit, 2);
  assert.deepEqual(
    block.layers.map(({ stage, cubes }) => [stage, cubes]),
    [
      ["clone", 1500],
      ["install", 6000],
      ["build", 2000],
      ["upload", 400],
      ["activate", 2],
    ],
  );
  assert.equal(block.count, 9902);
  assert.equal(block.cubes.length, block.count * 4);
  assert.equal(block.looks.length, block.count * 3);
});

test("every stage starts a new row, and no two cubes share a place", () => {
  const { layers, cubes, count, height, side } = layOut(trace, trace.total!);
  let bottom = 0;
  for (const layer of layers) {
    assert.equal(layer.bottom, bottom);
    assert.equal(layer.rows, Math.ceil(layer.cubes / side ** 2));
    bottom += layer.rows;
  }
  assert.equal(bottom, height);
  const places = new Set<string>();
  for (let i = 0; i < count; i++) places.add(cubes.subarray(i * 4, i * 4 + 3).join());
  assert.equal(places.size, count);
});

test("cubes are earned in order, while their stage was running", () => {
  const { cubes, looks, count } = layOut(trace, trace.total!);
  let last = 0;
  for (let i = 0; i < count; i++) {
    const time = cubes[i * 4 + 3]!;
    const { start, end } = trace.segments[looks[i * 3]!]!;
    assert.ok(time >= last && time >= start && time <= end! + 1e-3);
    last = time;
  }
});

test("knows which cubes nobody can see, and since when", () => {
  for (const at of [1.5, 9, 17.2, trace.total!]) {
    const { cubes, looks, count } = layOut(trace, at);
    const place = (x: number, y: number, z: number) => `${x} ${y} ${z}`;
    const times = new Map<string, number>();
    for (let i = 0; i < count; i++) times.set(place(cubes[i * 4]!, cubes[i * 4 + 1]!, cubes[i * 4 + 2]!), cubes[i * 4 + 3]!);
    let covered = 0;
    for (let i = 0; i < count; i++) {
      const [x, y, z] = [cubes[i * 4]!, cubes[i * 4 + 1]!, cubes[i * 4 + 2]!];
      const around = [[x - 1, y, z], [x + 1, y, z], [x, y, z - 1], [x, y, z + 1], [x, y + 1, z]].map(([a, b, c]) => times.get(place(a!, b!, c!)));
      // The floor covers the lowest row from below.
      around.push(y < 1 ? 0 : times.get(place(x, y - 1, z)));
      const isCovered = !around.includes(undefined);
      assert.equal(looks[i * 3 + 2], isCovered ? Math.max(...(around as number[])) : NEVER);
      if (isCovered) covered++;
    }
    assert.ok(covered > count * 0.4, `${covered} of ${count}`);
  }
});

test("a build that is still running only shows what has happened", () => {
  const running: Trace = { ...trace, segments: [trace.segments[0]!, { stage: "install", start: 3.2, end: null }], total: null };
  const block = layOut(running, 5.2, 20);
  assert.deepEqual(
    block.layers.map(({ stage, cubes }) => [stage, cubes]),
    [
      ["clone", 1500],
      ["install", 1000],
    ],
  );
  // The scale is the one of the finished build, so that the block does not shrink on the way.
  assert.equal(block.side, layOut(trace, 20).side);
  assert.deepEqual(layOut(running, 1).layers.map(({ stage }) => stage), ["clone"]);
});

test("the shortest stage still gets a cube, and the longest build does not get too many", () => {
  assert.equal(layOut({ ...trace, segments: [{ stage: "clone", start: 0, end: 0 }], total: 0 }, 0).count, 1);
  for (const seconds of [0.5, 9, 60, 491, 3600, 100_000]) {
    const { count, side } = layOut({ origin: 0, segments: [{ stage: "clone", start: 0, end: seconds }], total: seconds }, seconds);
    assert.ok(count > 0 && count <= 20_000, `${count} cubes for ${seconds} seconds`);
    assert.equal(side % 2, 1);
  }
  assert.equal(unitFor(8), 1);
  assert.equal(unitFor(491), 50);
  assert.equal(describeUnit(5), "5 ms");
  assert.equal(describeUnit(2000), "2 s");
});

test("before the first build, whole layers hover above each other", () => {
  const { cubes, looks, count, side, height } = apart();
  assert.equal(cubes.length, count * 4);
  assert.equal(looks.length, count * 3);
  const times = new Map<string, number>();
  for (let i = 0; i < count; i++) times.set(cubes.subarray(i * 4, i * 4 + 3).join(), cubes[i * 4 + 3]!);
  assert.equal(times.size, count);

  const rows = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const [x, y, z, time] = cubes.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number];
    rows.set(y, (rows.get(y) ?? 0) + 1);
    // The engine relies on the order, from the bottom to the top and one after the other.
    assert.ok(time >= 0 && time < 1 && y + 0.5 <= height);
    if (i > 0) assert.ok(cubes[i * 4 - 3]! <= y && cubes[i * 4 - 1]! < time);
    const around = [[x - 1, y, z], [x + 1, y, z], [x, y, z - 1], [x, y, z + 1], [x, y - 1, z], [x, y + 1, z]].map((place) => times.get(place.join()));
    if (y < 1) around[4] = 0; // The floor
    const covered = around.includes(undefined) ? NEVER : Math.max(...(around as number[]));
    assert.ok(Math.abs(looks[i * 3 + 2]! - covered) < 1e-6);
  }
  assert.ok([...rows.values()].every((cubes) => cubes === side ** 2));
  const heights = [...rows.keys()];
  assert.equal(heights.filter((y, i) => i > 0 && y - heights[i - 1]! > 1).length, 4);
});
