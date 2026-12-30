import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { pack } from "tar-stream";
import { summarize } from "../benchmark/statistics.ts";
import { cacheKey } from "../src/dependency-cache.ts";
import { planBuild } from "../src/detect.ts";
import { readOutput, safePath } from "../src/output.ts";

const plan = (manifest: object, names: string[] = [], locks = {}) =>
  planBuild({ names, packageJson: JSON.stringify(manifest), pnpmLock: null, yarnLock: null, ...locks });
const scripts = { build: "x" };

test("detects the package manager", () => {
  assert.deepEqual(plan({ scripts }, ["package-lock.json"]).install, ["npm", "ci", "--prefer-offline"]);
  assert.deepEqual(plan({ scripts }).install, ["npm", "install", "--prefer-offline"]);
  assert.equal(plan({ scripts }, ["pnpm-lock.yaml"], { pnpmLock: "lockfileVersion: '9.0'" }).install[1], "pnpm@10");
  assert.equal(plan({ scripts }, ["pnpm-lock.yaml"], { pnpmLock: "lockfileVersion: '6.0'" }).install[1], "pnpm@8");
  assert.equal(plan({ scripts }, ["yarn.lock"], { yarnLock: "# yarn lockfile v1" }).install[1], "yarn@1");
  assert.equal(plan({ scripts }, ["yarn.lock"], { yarnLock: "__metadata:" }).install[1], "yarn@4");
  assert.equal(plan({ scripts, packageManager: "pnpm@9.1.0" }).install[1], "pnpm");
  assert.equal(plan({}).packageManager, null);
  assert.throws(() => plan({ scripts }, ["bun.lock"]), /Bun is not supported/);
  assert.throws(() => planBuild({ names: [], packageJson: "{", pnpmLock: null, yarnLock: null }), /not valid JSON/);
});

test("uses another cache when the lockfile, Node or the package manager changes", () => {
  const identity = { packageManager: "pnpm@10", nodeVersion: "v22.1.0", lockfileHash: "a" };
  const keys = [
    identity,
    { ...identity, packageManager: "pnpm@9.1.0" },
    { ...identity, nodeVersion: "v24.0.0" },
    { ...identity, lockfileHash: "b" },
  ].map(cacheKey);
  assert.equal(new Set(keys).size, 4);
  assert.equal(cacheKey({ ...identity }), keys[0]);
  assert.equal(plan({ scripts, packageManager: "pnpm@9.1.0" }, ["pnpm-lock.yaml"]).packageManagerVersion, "pnpm@9.1.0");
  assert.equal(plan({ scripts }, ["package-lock.json", "npm-shrinkwrap.json"]).lockfile, "npm-shrinkwrap.json");
  assert.equal(plan({ scripts }).lockfile, null);
});

test("calculates the median and p95", () => {
  assert.deepEqual(summarize([10, 1, 2, 3, 4, 5, 6, 7, 8, 9]), { median: 5.5, p95: 9.55, min: 1, max: 10 });
  assert.deepEqual(summarize([7]), { median: 7, p95: 7, min: 7, max: 7 });
});

test("rejects paths that leave the output folder", () => {
  assert.equal(safePath("./assets/app.js"), "assets/app.js");
  assert.equal(safePath("a..b/..c"), "a..b/..c");
  for (const path of ["../x", "a/../../x", "/etc/passwd", "a//b", "a/./b", "..\\x", "a\nb", "./", ".//etc/x"]) {
    assert.throws(() => safePath(path), /unsafe path/, path);
  }
});

test("checks every entry of the output archive", async () => {
  const read = async (header: Parameters<ReturnType<typeof pack>["entry"]>[0], content = "") => {
    const tar = pack();
    tar.entry(header, content);
    tar.finalize();
    const files: string[] = [];
    const total = await readOutput(Readable.from(tar), 10, async (path) => void files.push(path));
    return { files, ...total };
  };
  assert.deepEqual(await read({ name: "./a.txt" }, "hello"), { files: ["a.txt"], count: 1, bytes: 5 });
  await assert.rejects(read({ name: "../../a.txt" }, "x"), /unsafe path/);
  await assert.rejects(read({ name: "a", type: "symlink", linkname: "/etc" }), /symlink/);
  await assert.rejects(read({ name: "a", type: "link", linkname: "b" }), /symlink/);
  await assert.rejects(read({ name: "a", type: "fifo" }), /special file/);
  await assert.rejects(read({ name: "a" }, "12345678901"), /larger than/);
});

test("stops reading an archive that never ends", async () => {
  const header = async (type: "directory" | "file") => {
    const tar = pack();
    tar.entry({ name: "d", type });
    tar.finalize();
    for await (const chunk of tar) return (chunk as Buffer).subarray(0, 512);
    throw new Error("empty");
  };
  const repeat = (block: Buffer) => Readable.from((function* () {
    for (const many = Buffer.concat(Array(100).fill(block)); ; ) yield many;
  })());
  await assert.rejects(readOutput(repeat(await header("directory")), 10, async () => {}), /too many entries/);
  // Extended headers belong to the next entry. If none follows, there is never an entry to count.
  const extended = Buffer.from(await header("file"));
  extended.write("g", 156);
  extended.fill(" ", 148, 156);
  extended.write(`${extended.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  await assert.rejects(readOutput(repeat(extended), 10, async () => {}), /too many entries/);
});
