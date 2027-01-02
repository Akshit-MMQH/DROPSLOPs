// Runs in a container. See ../agent.test.ts.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { beforeEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { MAX_ENTRIES, MAX_FILE_BYTES, MAX_MESSAGE_BYTES } from "@dropslop/shared";
import { Files, problemOf } from "../../src/files.ts";

const ROOT = "/workspace/repo";
const files = new Files(ROOT);
const at = (path: string) => `${ROOT}/${path}`;
const SECRET = "not for anyone";

/** What is in all of /workspace outside the repository. Nothing here may ever change it. */
const outside = () => spawnSync("find", ["/workspace", "-path", ROOT, "-prune", "-o", "-printf", "%p %l %s\n"], { encoding: "utf8" }).stdout;

beforeEach(() => {
  for (const name of readdirSync("/workspace")) rmSync(`/workspace/${name}`, { recursive: true });
  mkdirSync(at("src"), { recursive: true });
  mkdirSync("/workspace/home");
  writeFileSync(at("src/a.txt"), "inside");
  writeFileSync("/workspace/secret.txt", SECRET);
  writeFileSync("/workspace/home/secret.txt", SECRET);
});

const problem = (work: Promise<unknown>) => work.then(() => "worked", problemOf);

/** Everything that can be done with a path. */
const actions = (path: string) => ({
  list: () => files.list(path),
  read: () => files.read(path),
  write: () => files.write(path, Buffer.from("changed")),
  "rename from": () => files.rename(path, "src/new.txt"),
  "rename to": () => files.rename("src/a.txt", path),
  delete: () => files.delete(path),
  watch: () => files.watch(path, () => {}),
});

test("lists, reads, writes, renames and deletes", async () => {
  const binary = Buffer.from(Array.from({ length: 70_000 }, (_, i) => i % 256));
  await files.write("new/folder/ünïcode ✓ 'quoted'.bin", binary);
  assert.deepEqual(await files.read("new/folder/ünïcode ✓ 'quoted'.bin"), binary);
  await files.write("empty", Buffer.alloc(0));
  assert.equal((await files.read("empty")).length, 0);

  writeFileSync(at("run.sh"), "old");
  chmodSync(at("run.sh"), 0o755);
  await files.write("run.sh", Buffer.from("new"));
  assert.equal(statSync(at("run.sh")).mode & 0o777, 0o755, "still executable");

  await files.rename("new/folder", "src/moved");
  symlinkSync("a.txt", at("src/link"));
  const { entries, truncated } = await files.list("src");
  assert.deepEqual(entries.sort((a, b) => a.name.localeCompare(b.name)), [
    { name: "a.txt", type: "file", size: 6 },
    { name: "link", type: "link", size: 5 },
    { name: "moved", type: "folder", size: entries.find(({ name }) => name === "moved")!.size },
  ]);
  assert.equal(truncated, false);
  assert.deepEqual((await files.list("")).entries.map(({ name }) => name).sort(), ["empty", "new", "run.sh", "src"]);

  await files.delete("src");
  await files.delete("run.sh");
  assert.deepEqual(readdirSync(ROOT).sort(), ["empty", "new"]);
});

test("says what is wrong", async () => {
  assert.equal(await problem(files.read("nope")), "not-found");
  assert.equal(await problem(files.list("nope/deeper")), "not-found");
  assert.equal(await problem(files.delete("nope")), "not-found");
  assert.equal(await problem(files.rename("nope", "x")), "not-found");
  assert.equal(await problem(files.rename("src/a.txt", "nope/x")), "not-found");
  assert.equal(await problem(files.read("src")), "wrong-type");
  assert.equal(await problem(files.write("src", Buffer.from("x"))), "wrong-type");
  assert.equal(await problem(files.list("src/a.txt")), "wrong-type");
  assert.equal(await problem(files.write("src/a.txt/b", Buffer.from("x"))), "wrong-type");
  assert.equal(await problem(files.rename("src", "src/inside-itself")), "not-allowed");
  writeFileSync(at("b.txt"), "b");
  assert.equal(await problem(files.rename("b.txt", "src/a.txt")), "exists");
  assert.equal(readFileSync(at("src/a.txt"), "utf8"), "inside");
  for (const action of [() => files.read(""), () => files.write("", Buffer.alloc(0)), () => files.delete(""), () => files.rename("", "x"), () => files.rename("src", "")]) {
    assert.equal(await problem(action()), "not-allowed", "the repository itself stays");
  }
});

describe("stays inside the repository", () => {
  test("with any path", async () => {
    const before = outside();
    const paths = [
      "..", "../secret.txt", "../home", "src/../../secret.txt", "src/..", "/etc/passwd", "/workspace/secret.txt", "//etc", "/",
      ".", "./src", "src/", "src//a.txt", "src/./a.txt", "../repo/src/a.txt", "~/../../secret.txt/..",
    ];
    for (const path of paths) {
      for (const [name, action] of Object.entries(actions(path))) assert.equal(await problem(action()), "not-allowed", `${name} ${path}`);
    }
    // These only look like a way out. They are ordinary names.
    for (const path of ["..\\secret.txt", "%2e%2e", "..."]) assert.equal(await problem(files.read(path)), "not-found", path);
    assert.equal(outside(), before);
    assert.equal(readFileSync(at("src/a.txt"), "utf8"), "inside");
  });

  test("with links that lead out", async () => {
    const links: Record<string, string> = {
      file: "/workspace/secret.txt", relative: "../secret.txt", folder: "/workspace/home", "folder-relative": "../home", up: "..",
      system: "/etc", root: "/", process: "/proc/self/root", variables: "/proc/self/environ", open: "/proc/self/cwd",
      chain: "file", "chain-folder": "src/../folder", missing: "/workspace/created.txt", "missing-folder": "/workspace/created", sibling: "/workspace/repo-2",
    };
    mkdirSync("/workspace/repo-2");
    writeFileSync("/workspace/repo-2/secret.txt", SECRET);
    for (const [name, target] of Object.entries(links)) symlinkSync(target, at(name));
    const before = outside();
    for (const name of Object.keys(links)) {
      for (const path of [name, `${name}/secret.txt`, `${name}/new.txt`, `${name}/new/new.txt`]) {
        for (const [action, run] of Object.entries(actions(path))) {
          // What a link is called, and that it is there, is the repository's own business.
          if (path === name && /rename|delete/.test(action)) continue;
          const result = await problem(run());
          assert.ok(["not-allowed", "not-found", "wrong-type"].includes(result), `${action} ${path}: ${result}`);
        }
      }
      assert.equal(await problem(files.write(name, Buffer.from("changed"))), "not-allowed", name);
    }
    assert.equal(outside(), before);

    for (const name of Object.keys(links)) {
      await files.rename(name, `src/${name}`);
      assert.ok(lstatSync(at(`src/${name}`)).isSymbolicLink());
    }
    await files.delete("src/file");
    await files.delete("src/folder");
    await files.delete("src"); // With all the other links in it
    assert.equal(outside(), before, "only the links are gone");
    assert.deepEqual(readdirSync(ROOT), []);
  });

  test("and follows links that do not lead out", async () => {
    symlinkSync("src", at("folder"));
    symlinkSync(at("src/a.txt"), at("absolute"));
    symlinkSync("../src/../folder/a.txt", at("src/around"));
    for (const path of ["folder/a.txt", "absolute", "src/around", "folder/around"]) assert.equal(String(await files.read(path)), "inside", path);
    assert.equal((await files.list("folder")).entries.length, 2);
    await files.write("absolute", Buffer.from("through a link"));
    assert.ok(lstatSync(at("absolute")).isSymbolicLink());
    assert.equal(readFileSync(at("src/a.txt"), "utf8"), "through a link");
    await files.write("folder/new/b.txt", Buffer.from("b"));
    assert.equal(readFileSync(at("src/new/b.txt"), "utf8"), "b");

    symlinkSync("loop-2", at("loop-1"));
    symlinkSync("loop-1", at("loop-2"));
    assert.equal(await problem(files.read("loop-1")), "not-allowed");
    assert.equal(await problem(files.write("loop-1", Buffer.from("x"))), "not-allowed");
    assert.equal(await problem(files.write("loop-1/x", Buffer.from("x"))), "not-allowed");
  });

  test("if the repository itself is replaced by a link", async () => {
    renameSync(ROOT, "/workspace/away");
    symlinkSync("/workspace/home", ROOT);
    const before = outside();
    for (const path of ["secret.txt", "new.txt", "new/new.txt"]) {
      for (const [name, action] of Object.entries(actions(path))) {
        const result = await problem(action());
        assert.ok(["not-allowed", "not-found", "wrong-type"].includes(result), `${name} ${path}: ${result}`);
      }
    }
    assert.equal(await problem(files.list("")), "not-allowed");
    assert.equal(await problem(files.read("secret.txt")), "not-allowed");
    assert.equal(outside(), before);
  });

  test("while a link constantly changes between inside and outside", async () => {
    mkdirSync(at("real"));
    writeFileSync(at("real/secret.txt"), "inside");
    symlinkSync("real", at("swap"));
    const swapper = spawn(process.execPath, ["-e", `
      const { renameSync, symlinkSync } = require("node:fs");
      process.chdir(${JSON.stringify(ROOT)});
      for (let i = 0; ; i++) {
        symlinkSync(i % 2 ? "real" : "/workspace/home", "next");
        renameSync("next", "swap");
      }`]);
    await sleep(200);
    const counts: Record<string, number> = {};
    try {
      const end = Date.now() + 6000;
      for (let i = 0; Date.now() < end; i++) {
        const result = await files.read("swap/secret.txt").then(String, problemOf);
        counts[result] = (counts[result] ?? 0) + 1;
        await files.write(`swap/new-${i % 10}.txt`, Buffer.from("x")).catch(() => {});
        await files.delete(`swap/new-${i % 10}.txt`).catch(() => {});
      }
    } finally {
      assert.equal(swapper.exitCode, null, "it was changing all the time");
      swapper.kill("SIGKILL");
    }
    assert.ok(counts.inside! > 50 && counts["not-allowed"]! > 50, `both cases happened: ${JSON.stringify(counts)}`);
    assert.equal(counts[SECRET], undefined);
    assert.deepEqual(readdirSync("/workspace/home"), ["secret.txt"]);
  });
});

test("does not wait for pipes, and refuses everything that is no file", async (t) => {
  spawnSync("mkfifo", [at("pipe")]);
  const server = createServer().listen(at("socket"));
  t.after(() => server.close());
  symlinkSync("/dev/zero", at("zero"));
  await sleep(50);
  assert.equal(await problem(files.read("pipe")), "wrong-type");
  assert.equal(await problem(files.write("pipe", Buffer.from("x"))), "wrong-type");
  assert.equal(await problem(files.read("socket")), "wrong-type");
  assert.equal(await problem(files.read("zero")), "not-allowed");
});

test("limits the size of files and lists", async () => {
  const largest = Buffer.alloc(MAX_FILE_BYTES, 255);
  await files.write("largest", largest);
  assert.ok(largest.equals(await files.read("largest")));
  writeFileSync(at("larger"), Buffer.alloc(MAX_FILE_BYTES + 1));
  assert.equal(await problem(files.read("larger")), "too-large");

  mkdirSync(at("many"));
  for (let i = 0; i < MAX_ENTRIES + 10; i++) writeFileSync(at(`many/${i}`), "");
  const many = await files.list("many");
  assert.deepEqual([many.entries.length, many.truncated], [MAX_ENTRIES, true]);

  // In JSON, each of these names is six times as long.
  mkdirSync(at("long"));
  for (let i = 0; i < 4000; i++) writeFileSync(at(`long/${i}${"\u0001".repeat(245)}`), "");
  const long = await files.list("long");
  assert.equal(long.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(long)) < MAX_MESSAGE_BYTES);
});

test("reports changes in a folder", async () => {
  const seen: unknown[] = [];
  const stop = await files.watch("src", (change) => seen.push(change));
  const changes = async () => {
    await sleep(250);
    return seen.splice(0);
  };
  await files.write("src/b.txt", Buffer.from("b"));
  writeFileSync(at("src/c.txt"), "c");
  const [first, ...rest] = (await changes()) as { names: string[] }[];
  assert.deepEqual([first!.names.sort(), rest], [["b.txt", "c.txt"], []], "together, and without the temporary file");
  for (let i = 0; i < 300; i++) writeFileSync(at(`src/${i}`), "");
  assert.deepEqual((await changes()).at(-1), { names: null }, "too many to name");

  await files.rename("src", "moved");
  assert.deepEqual(await changes(), ["gone"]);
  mkdirSync(at("src"));
  writeFileSync(at("src/x"), "");
  assert.deepEqual(await changes(), [], "it has ended");

  const stopSecond = await files.watch("src", (change) => seen.push(change));
  stopSecond();
  stop();
  writeFileSync(at("src/y"), "");
  assert.deepEqual(await changes(), []);
  assert.ok(!existsSync(at("src/b.txt")));
});

test("leaves nothing open and no temporary files", async () => {
  symlinkSync("/workspace/home", at("out"));
  const open = () => readdirSync("/proc/self/fd").length;
  const before = open();
  for (let i = 0; i < 200; i++) {
    for (const path of ["src/a.txt", "out/secret.txt", "nope/x", "src"]) {
      await Promise.all([files.read(path), files.list(path), files.write(path, Buffer.from("x")), files.rename(path, "src/a.txt")].map(problem));
    }
  }
  assert.ok(open() <= before + 1, `${before} before, ${open()} after`);
  assert.deepEqual(readdirSync(at("src")), ["a.txt"]);
});
