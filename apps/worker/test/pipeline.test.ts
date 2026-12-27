import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { uploadFile } from "../src/storage.ts";
import { recover, runDeployment } from "../src/pipeline.ts";
import { closeContext, createContext, createDeployment, inspect, readFile, setUp, tearDownRepos } from "./harness.ts";

const context = createContext("main");

async function build(fixture: string, overrides = {}) {
  const custom = { ...context, limits: { ...context.limits, ...overrides } };
  const id = await createDeployment(context.db, fixture);
  await runDeployment(custom, id);
  return { id, ...(await inspect(context, id)) };
}

function assertFailedCleanly(result: Awaited<ReturnType<typeof build>>, reason: RegExp) {
  assert.equal(result.deployment.status, "failed");
  assert.match(result.deployment.errorReason ?? "", reason);
  assert.ok(result.deployment.finishedAt);
  assert.deepEqual(result.files, [], "nothing stays in storage");
  assert.equal(result.containers, "", "the container is gone");
}

before(() => setUp(context));
after(async () => {
  await tearDownRepos();
  await closeContext(context);
});

describe("build pipeline", { concurrency: 4 }, () => {
  it("builds and uploads a Vite React site", async () => {
    const result = await build("vite");
    assert.equal(result.deployment.status, "ready", `${result.deployment.errorReason}\n${result.log}`);
    assert.equal(result.deployment.errorReason, null);
    assert.deepEqual(Object.keys(result.deployment.stageTimings).sort(), ["build", "clone", "install", "upload"]);
    assert.ok(result.files.includes("index.html"));
    assert.ok(result.files.some((file) => /^assets\/.+\.js$/.test(file)));
    assert.match((await readFile(context, result.id, "index.html")).type ?? "", /^text\/html/);
    assert.equal(result.containers, "");
  });

  it("uploads a plain HTML site without building", async () => {
    const result = await build("html");
    assert.equal(result.deployment.status, "ready", result.log);
    assert.deepEqual(result.files, ["css/site.css", "index.html"]);
    assert.equal(result.containers, "");
  });

  it("reports a broken build", async () => {
    const result = await build("broken");
    assertFailedCleanly(result, /^The build failed \(exit code 1\)$/);
    assert.match(result.log, /Cannot resolve \.\/missing\.js/);
  });

  it("stops an infinite loop", async () => {
    const result = await build("loop", { timeoutSeconds: 15 });
    assertFailedCleanly(result, /^The build took longer than the 15 second limit \(during build\)$/);
  });

  it("rejects an oversized output", async () => {
    assertFailedCleanly(await build("oversized"), /^The output is larger than the 10 MB limit$/);
  });

  it("rejects a symlink in the output", async () => {
    assertFailedCleanly(await build("symlink"), /^The output contains a symlink.*passwd\.txt/);
  });

  it("reports a build that runs out of memory", async () => {
    assertFailedCleanly(await build("memory", { memoryMb: 512, diskMb: 128 }), /ran out of memory \(limit 512 MB\)/);
  });

  it("isolates build code", async () => {
    const result = await build("probe");
    assert.equal(result.deployment.status, "ready", result.log);
    const report = JSON.parse((await readFile(context, result.id, "report.json")).text);
    assert.deepEqual(report, {
      uid: 1000,
      capabilities: ["0000000000000000", "0000000000000000", "0000000000000000"],
      noNewPrivs: "1",
      memoryMax: String(1024 * 1024 * 1024),
      pidsMax: "512",
      cpuMax: "200000 100000",
      writesOutsideWorkspace: [],
      dockerSocket: false,
      reachable: [],
      proxy: { host: "403", loopback: "403", metadata: "403", otherPort: "403", github: "200" },
    });
  });

  it("cleans up when the worker shuts down during a build", async () => {
    const shutdown = new AbortController();
    const id = await createDeployment(context.db, "loop");
    const running = runDeployment({ ...context, shutdown: shutdown.signal }, id);
    await waitForBuild(id);
    shutdown.abort();
    await running;
    assertFailedCleanly({ id, ...(await inspect(context, id)) }, /^The build worker was stopped during the build$/);
  });
});

// Runs on its own, because recovery fails every build in the database that is still active.
it("cleans up after the worker is killed", async () => {
  const id = await createDeployment(context.db, "loop");
  const worker = spawn(process.execPath, [fileURLToPath(new URL("crash-worker.ts", import.meta.url)), id], {
    stdio: "inherit",
  });
  await waitForBuild(id);
  worker.kill("SIGKILL");
  await once(worker, "exit");
  // As if it had crashed halfway through the upload.
  await uploadFile(context.storage, id, "partial.txt", Buffer.from("x"), AbortSignal.timeout(5000));
  const before = await inspect(context, id);
  assert.equal(before.deployment.status, "building");
  assert.notEqual(before.containers, "", "the crash leaves a container behind");

  const restarted = createContext("crash");
  await recover(restarted);
  await closeContext(restarted);
  assertFailedCleanly({ id, ...(await inspect(context, id)) }, /^The build worker stopped unexpectedly/);
});

async function waitForBuild(id: string) {
  for (let i = 0; i < 150; i++) {
    const { deployment } = await inspect(context, id);
    if (deployment.stageTimings.build) return;
    await sleep(200);
  }
  throw new Error("The build did not start");
}
