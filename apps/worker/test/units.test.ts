import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { pack } from "tar-stream";
import { planBuild } from "../src/detect.ts";
import { readOutput, safePath } from "../src/output.ts";

const plan = (manifest: object, names: string[] = [], locks = {}) =>
  planBuild({ names, packageJson: JSON.stringify(manifest), pnpmLock: null, yarnLock: null, ...locks });
const scripts = { build: "x" };

test("detects the package manager", () => {
  assert.deepEqual(plan({ scripts }, ["package-lock.json"]).install, ["npm", "ci"]);
  assert.deepEqual(plan({ scripts }).install, ["npm", "install"]);
  assert.equal(plan({ scripts }, ["pnpm-lock.yaml"], { pnpmLock: "lockfileVersion: '9.0'" }).install[1], "pnpm@10");
  assert.equal(plan({ scripts }, ["pnpm-lock.yaml"], { pnpmLock: "lockfileVersion: '6.0'" }).install[1], "pnpm@8");
  assert.equal(plan({ scripts }, ["yarn.lock"], { yarnLock: "# yarn lockfile v1" }).install[1], "yarn@1");
  assert.equal(plan({ scripts }, ["yarn.lock"], { yarnLock: "__metadata:" }).install[1], "yarn@4");
  assert.equal(plan({ scripts, packageManager: "pnpm@9.1.0" }).install[1], "pnpm");
  assert.equal(plan({}).packageManager, null);
  assert.throws(() => plan({ scripts }, ["bun.lock"]), /Bun is not supported/);
  assert.throws(() => planBuild({ names: [], packageJson: "{", pnpmLock: null, yarnLock: null }), /not valid JSON/);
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
