import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadEnv } from "@dropslop/config";
import { BUILDER_IMAGE, docker, removeContainers } from "@dropslop/containers";
import { type WorkspaceStatus, workspaceStatus, workspaces } from "@dropslop/db";
import { transition } from "@dropslop/services";
import { eq } from "drizzle-orm";
import { Box } from "../src/box.ts";
import { type ManagerContext, WorkspaceManager } from "../src/manager.ts";
import {
  addWorkspace,
  containerId,
  contents,
  cloneUrls,
  inside,
  limits,
  read,
  setUp,
  shell,
  startProxy,
  stopProxy,
  tearDown,
  waitFor,
  waitForStatus,
} from "./harness.ts";

/** Stands for any program on a server that listens on all addresses. */
const HOST_PROGRAM = "dropslop-test-host-workspaces";
const EVERYTHING = ["container", "network", "volume"];

let context: ManagerContext;
let manager: WorkspaceManager;

before(async () => {
  await removeContainers([HOST_PROGRAM]);
  [context] = await Promise.all([
    setUp("main"),
    startProxy("main"),
    docker(["run", "--detach", "--rm", `--name=${HOST_PROGRAM}`, "--network=host", BUILDER_IMAGE,
      "node", "-e", "require('net').createServer().listen({ port: 18099, host: '0.0.0.0', reusePort: true })"]),
  ]);
  manager = new WorkspaceManager(context);
  await manager.start();
});
after(async () => {
  await manager.stop();
  await tearDown(context);
  await Promise.all([removeContainers([HOST_PROGRAM]), stopProxy("main")]);
});

async function create(repo = "html") {
  const id = await addWorkspace(context.db, repo);
  await manager.changed(id);
  await waitForStatus(context.db, id, "running");
  return id;
}

/** Does what the API does. */
async function change(id: string, to: "sleeping" | "waking" | "deleted") {
  assert.ok(await transition(context.db, id, to), `cannot be ${to} now`);
  await manager.changed(id);
  if (to === "waking") await waitForStatus(context.db, id, "running");
  const expected = { waking: EVERYTHING, sleeping: ["volume"], deleted: [] }[to];
  await waitFor(`only ${expected} to be left`, async () => (await contents(context, id)).join() === expected.join());
}

describe("workspaces", { concurrency: 4 }, () => {
  it("keeps files over a stop and a start", async () => {
    const id = await create("vite");
    await shell(context, id, `
      cd repo
      echo "// changed" >> src/main.jsx
      echo new > untracked.txt
      mkdir -p node_modules/thing && echo installed > node_modules/thing/index.js && ln -s thing node_modules/link
      head -c 3000000 /dev/urandom > picture.bin
      git switch --quiet --create feature
      git add src && git -c user.name=me -c user.email=me@example.com commit --quiet --message work
      echo setting > ../home/.setting
      chmod 600 untracked.txt
      echo gone > /tmp/temporary`);
    const everything = `
      cd /workspace
      find . -type f -print0 | sort -z | xargs -0 sha256sum
      find . -printf '%p %m %U:%G %T@ %l\\n' | grep -v '^. ' | sort
      cd repo && git log --format='%H %s' && git --no-optional-locks status --porcelain --branch`;
    const before = await shell(context, id, everything);
    assert.match(before, /picture\.bin/);
    assert.match(before, /work\n/);
    const container = await containerId(context, id);

    await change(id, "sleeping");
    await change(id, "waking");
    assert.notEqual(await containerId(context, id), container, "it is a new container");
    assert.equal(await shell(context, id, everything), before);
    assert.equal(await shell(context, id, "ls /tmp/temporary 2>/dev/null || echo none"), "none");
  });

  it("isolates workspaces like builds", async () => {
    const id = await create("probe");
    await shell(context, id, "cd repo && node build.mjs");
    const report = JSON.parse(await shell(context, id, "cat repo/dist/report.json"));
    // The same program and the same answers as in the test for builds, apart from the limits
    assert.deepEqual(report, {
      uid: 1000,
      capabilities: ["0000000000000000", "0000000000000000", "0000000000000000"],
      noNewPrivs: "1",
      memoryMax: String(limits.memoryMb * 1024 * 1024),
      pidsMax: "512",
      cpuMax: "100000 100000",
      writesOutsideWorkspace: [],
      dockerSocket: false,
      reachable: [],
      proxy: {
        host: "403", loopback: "403", metadata: "403", azure: "403", decimal: "403", short: "403", ipv6: "403",
        otherPort: "403", github: "200",
      },
      routes: 0,
      dns: false,
    });

    const [settings] = JSON.parse(await docker(["container", "inspect", inside(context, id).name]));
    assert.deepEqual(settings.Mounts.map(({ Type, Name }: { Type: string; Name: string }) => [Type, Name]), [["volume", inside(context, id).name]]);
    assert.deepEqual([settings.HostConfig.PortBindings, settings.HostConfig.Privileged], [{}, false]);
    // No secret of the platform. The exact list, so that nothing can be added without noticing it here.
    const names = settings.Config.Env.map((entry: string) => entry.split("=")[0]).sort();
    assert.deepEqual(names, [
      "COREPACK_ENABLE_DOWNLOAD_PROMPT", "COREPACK_HOME", "GIT_TERMINAL_PROMPT", "HOME", "HTTPS_PROXY", "HTTP_PROXY",
      "NODE_USE_ENV_PROXY", "NODE_VERSION", "PATH", "YARN_HTTPS_PROXY", "YARN_HTTP_PROXY", "YARN_VERSION", "http_proxy", "https_proxy",
    ]);
    const { ENCRYPTION_KEY } = loadEnv(["ENCRYPTION_KEY"]);
    assert.ok(!JSON.stringify(settings).includes(ENCRYPTION_KEY));
  });

  it("keeps workspaces apart from each other and from builds", async () => {
    const [a, b] = await Promise.all([create(), create()]);
    const build = "dropslop-test-neighbour";
    const listen = ["node", "-e", "require('net').createServer((s) => s.end('hello')).listen(8080, '0.0.0.0')"];
    await removeContainers([build]);
    await docker(["run", "--detach", "--rm", `--name=${build}`, "--network=dropslop-builds", BUILDER_IMAGE, ...listen]);
    await docker(["exec", "--detach", inside(context, a).name, ...listen]);
    await sleep(500);
    const address = (name: string) => docker(["container", "inspect", "--format={{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", name]);
    const connect = (from: string, to: string) =>
      shell(context, from, `node -e '
        const socket = require("net").connect({ host: "${to}", port: 8080, timeout: 2000 });
        const done = (result) => { console.log(result); process.exit(); };
        socket.on("connect", () => done("reached")).on("error", () => done("refused")).on("timeout", () => done("refused"))'`);
    const [addressOfA, addressOfBuild] = await Promise.all([address(inside(context, a).name), address(build)]);
    try {
      assert.equal(await connect(a, addressOfA), "reached", "the program answers, so the test works");
      assert.equal(await connect(b, addressOfA), "refused");
      assert.equal(await connect(b, addressOfBuild), "refused");
    } finally {
      await removeContainers([build]);
    }
  });

  it("deletes everything, also while it is still cloning", async () => {
    const id = await create();
    await change(id, "deleted");

    // A manager of its own, whose clones never end
    const other = await setUp("main_slow");
    const slow = new WorkspaceManager({ ...other, cloneUrl: cloneUrls.hanging });
    await slow.start();
    const cloning = await addWorkspace(other.db);
    await slow.changed(cloning);
    await waitFor("the clone to run", async () => (await contents(other, cloning)).includes("container"));
    await sleep(300);
    const started = Date.now();
    assert.ok(await transition(other.db, cloning, "deleted"));
    await slow.changed(cloning);
    await waitFor("everything to go", async () => (await contents(other, cloning)).length === 0);
    assert.ok(Date.now() - started < 30_000, "it does not wait for the clone");
    await slow.stop();
    await tearDown(other);
  });

  it("says why a workspace cannot start, and can try again", async () => {
    const { db } = context;
    const id = await addWorkspace(db, "no-such-repository");
    await manager.changed(id);
    assert.match((await waitForStatus(db, id, "failed")).reason!, /^The repository could not be cloned/);
    await waitFor("only the volume to be left", async () => (await contents(context, id)).join() === "volume");
    await db.update(workspaces).set({ repoUrl: "html" }).where(eq(workspaces.id, id));
    await change(id, "waking");
    assert.equal(await shell(context, id, "ls repo/index.html"), "repo/index.html");

    // Not replaced by a new clone, which would hide that somebody's work is gone
    await change(id, "sleeping");
    await new Box(id, context.managerId).removeVolume();
    assert.ok(await transition(db, id, "waking"));
    await manager.changed(id);
    assert.match((await waitForStatus(db, id, "failed")).reason!, /^Its files no longer exist/);
    assert.ok(!(await contents(context, id)).includes("volume"));
  });

  it("notices when a container ends, and connects a new proxy", async () => {
    const { db } = context;
    const id = await create();
    const { name } = inside(context, id);
    // What happens to all networks when the proxy is replaced
    await docker(["network", "disconnect", "--force", name, context.proxy]);
    const ask = () => shell(context, id, "git ls-remote git://workspace-proxy/html master").catch(() => "");
    assert.equal(await ask(), "");
    await waitFor("the proxy to be connected again", ask);

    await docker(["kill", name]);
    assert.equal((await waitForStatus(db, id, "failed")).reason, "It stopped unexpectedly");
    await change(id, "waking");
  });

  it("puts a workspace to sleep when its time is up", async () => {
    const other = await setUp("main_hours");
    const short = new WorkspaceManager({ ...other, limits: { ...limits, maxHours: 25 / 3600 } });
    await short.start();
    const id = await addWorkspace(other.db);
    await short.changed(id);
    await waitForStatus(other.db, id, "running");
    assert.match((await waitForStatus(other.db, id, "sleeping")).reason!, /^It was awake for/);
    await waitFor("only the volume to be left", async () => (await contents(other, id)).join() === "volume");
    await short.stop();
    await tearDown(other);
  });

  it("puts a workspace to sleep that takes up too much space, and lets it delete files", async () => {
    const { db } = context;
    const id = await create();
    await shell(context, id, `head -c ${(limits.diskMb + 20) * 1024 * 1024} /dev/zero > big`);
    assert.match((await waitForStatus(db, id, "sleeping")).reason!, /^Its files take up more than 60 MB/);

    await change(id, "waking");
    await sleep(4000);
    assert.equal((await read(db, id)).status, "running", "it stays awake as long as it does not grow");
    await shell(context, id, "head -c 9000000 /dev/zero > more");
    await waitForStatus(db, id, "sleeping");

    await change(id, "waking");
    await shell(context, id, "rm big more");
    await sleep(3000);
    await shell(context, id, `head -c ${(limits.diskMb - 5) * 1024 * 1024} /dev/zero > allowed`);
    await sleep(3000);
    assert.equal((await read(db, id)).status, "running", "up to the limit is fine");
  });

  it("removes what it does not know, but never a volume", async () => {
    const box = new Box(crypto.randomUUID(), context.managerId);
    const foreign = new Box(crypto.randomUUID(), "test-someone-else");
    const signal = AbortSignal.timeout(120_000);
    try {
      for (const unknown of [box, foreign]) {
        await unknown.createVolume();
        const disk = await unknown.measure(signal);
        // The manager may remove the network before there is a container in it.
        await waitFor("a container", async () => {
          try {
            await unknown.createNetwork();
            return await unknown.start(limits, disk, signal);
          } catch (error) {
            if (/not found|No such network/i.test(String(error))) return null;
            throw error;
          }
        });
      }
      await waitFor("the container to go", async () => (await box.state()) === null);
      await sleep(2000);
      assert.equal(await box.hasVolume(), true);
      assert.equal((await foreign.state())?.running, true, "another manager's container is left alone");
    } finally {
      for (const unknown of [box, foreign]) await unknown.remove({ volume: true });
    }

    // A volume whose workspace was deleted, as if the deletion had been interrupted
    const id = await addWorkspace(context.db, "html", { status: "deleted" });
    await new Box(id, context.managerId).createVolume();
    await waitFor("the volume to go", async () => (await contents(context, id)).length === 0);
  });

  it("waits for a container that Docker has not removed yet", async () => {
    const box = new Box(crypto.randomUUID(), "test-main_late");
    await box.createVolume();
    // Without the labels, so that it is only in the way
    await docker(["run", "--detach", "--rm", "--init", `--name=${box.name}-late`, `--volume=${box.name}:/workspace`, BUILDER_IMAGE, "sleep", "2"]);
    await box.remove({ volume: true });
    assert.equal(await box.hasVolume(), false);
  });
});

describe("states", () => {
  // Written out again here, so that a change of the table has to be made on purpose
  const allowed = [
    "creating running", "creating failed", "creating deleted",
    "running sleeping", "running failed", "running deleted",
    "sleeping waking", "sleeping deleted",
    "waking running", "waking failed", "waking deleted",
    "failed waking", "failed deleted",
  ];

  it("allows these changes and no others", async () => {
    const context = await setUp("main_states");
    const { db } = context;
    const seen: string[] = [];
    for (const from of workspaceStatus.enumValues) {
      for (const to of workspaceStatus.enumValues) {
        const id = await addWorkspace(db, "html", { status: from, reason: "old" });
        const changed = await transition(db, id, to, { reason: "new" });
        if (changed) seen.push(`${from} ${to}`);
        const { status, reason } = await read(db, id);
        assert.deepEqual([status, reason], changed ? [to, "new"] : [from, "old"]);
      }
    }
    assert.deepEqual(seen.sort(), allowed.sort());

    for (const [from, to] of [["sleeping", "waking"], ["running", "sleeping"], ["running", "deleted"]] as [WorkspaceStatus, WorkspaceStatus][]) {
      const id = await addWorkspace(db, "html", { status: from });
      const results = await Promise.all(Array.from({ length: 10 }, () => transition(db, id, to)));
      assert.equal(results.filter(Boolean).length, 1, "only one of several requests wins");
    }
    await tearDown(context);
  });

  it("has one place that changes them", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const writers = ["apps", "packages"]
      .flatMap((folder) => readdirSync(join(root, folder)).map((name) => join(folder, name, "src")))
      .flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).map((file) => join(folder, file)))
      .filter((file) => /\.tsx?$/.test(file) && /\.update\(workspaces\)/.test(readFileSync(join(root, file), "utf8")));
    assert.deepEqual(writers, [join("packages", "services", "src", "workspaces.ts")]);
  });
});
