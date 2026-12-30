import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { dependencyCaches, deployments, environmentVariables } from "@dropslop/db";
import { eq } from "drizzle-orm";
import { uploadFile } from "../src/storage.ts";
import { recover, runDeployment } from "../src/pipeline.ts";
import {
  closeContext,
  createContext,
  createDeployment,
  getProject,
  inspect,
  readFile,
  redeploy,
  saveVariables,
  setUp,
  tearDownRepos,
  visit,
} from "./harness.ts";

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
    assert.deepEqual(Object.keys(result.deployment.stageTimings).sort(), ["activate", "build", "clone", "install", "upload"]);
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

  it("installs from a cache that belongs to one project", async () => {
    const first = await build("vite");
    const cold = first.deployment.cache;
    assert.ok(cold?.status === "miss" && cold.bytes! > 1_000_000, JSON.stringify(cold));
    const { id: projectId } = await getProject(context.db, first.id);
    const entries = () => context.db.select().from(dependencyCaches).where(eq(dependencyCaches.projectId, projectId));
    const [entry] = await entries();
    assert.match(entry!.nodeVersion, /^v22\./);
    assert.equal(entry!.installMs, cold.installMs);

    const again = await redeploy(context.db, first.id);
    await runDeployment(context, again);
    const second = await inspect(context, again);
    assert.equal(second.deployment.status, "ready", second.log);
    const warm = second.deployment.cache;
    assert.ok(warm?.status === "hit", second.log);
    assert.equal(warm.coldInstallMs, cold.installMs);
    assert.equal(warm.savedMs, cold.installMs! - warm.restoreMs - warm.installMs);
    assert.deepEqual(second.files, first.files);

    // A damaged cache costs time, but does not break the deployment.
    const { client, bucket } = context.storage;
    const Key = `cache/${projectId}/${entry!.key}.tar`;
    await client.send(new PutObjectCommand({ Bucket: bucket, Key, Body: "not a tar file" }));
    const damaged = await redeploy(context.db, first.id);
    await runDeployment(context, damaged);
    const third = await inspect(context, damaged);
    assert.equal(third.deployment.status, "ready", third.log);
    assert.equal(third.deployment.cache?.status, "miss");
    assert.equal((await entries()).length, 1, "replaced by a good one");

    // The same lockfile in another project
    assert.equal((await build("vite")).deployment.cache?.status, "miss");
  });

  it("gives variables to the build, keeps them out of the log and warns when they become public", async () => {
    const id = await createDeployment(context.db, "variables");
    const values = {
      API_TOKEN: "s3cret-token-value",
      VITE_ADDRESS: "https://api.example.com",
      MULTILINE: "first-line-of-it\nsecond-line-of-it",
    };
    await saveVariables(context, id, values);
    const rows = JSON.stringify(await context.db.select().from(environmentVariables));
    for (const value of Object.values(values)) assert.ok(!rows.includes(value), "encrypted in the database");

    await runDeployment(context, id);
    const { deployment, log } = await inspect(context, id);
    assert.equal(deployment.status, "ready", log);
    assert.equal(deployment.cache?.status, "off");
    assert.match((await readFile(context, id, "index.html")).text, /https:\/\/api\.example\.com/);
    assert.match(log, /^token=\[REDACTED\]$/m);
    assert.match(log, /^lines=2$/m);
    assert.match(log, /^Warning: the value of VITE_ADDRESS is in index\.html/m);
    assert.ok(!log.includes("value of API_TOKEN"));
    for (const value of Object.values(values)) assert.ok(!log.includes(value));
  });

  it("does not build when the variables cannot be decrypted", async () => {
    const id = await createDeployment(context.db, "html");
    await saveVariables(context, id, { TOKEN: "x" });
    await context.db.update(environmentVariables).set({ name: "RENAMED" }).where(eq(environmentVariables.name, "TOKEN"));
    await runDeployment(context, id);
    assertFailedCleanly({ id, ...(await inspect(context, id)) }, /could not be decrypted/);
  });

  it("puts a finished site live and serves it", async () => {
    const { id, log } = await build("html");
    const { slug, activeDeploymentId } = await getProject(context.db, id);
    assert.equal(activeDeploymentId, id);
    assert.match(log, /\nLive$/);

    const home = await visit(context, slug);
    assert.equal(home.status, 200);
    assert.match(home.headers["content-type"] ?? "", /^text\/html/);
    assert.equal((await visit(context, id)).body, home.body, "also has an address of its own");
    assert.equal((await visit(context, slug, "/", { "if-none-match": home.headers.etag })).status, 304);
    const css = await visit(context, slug, "/css/site.css", { range: "bytes=0-3" });
    assert.deepEqual([css.status, css.body.length], [206, 4]);

    const accept = "text/html";
    assert.equal((await visit(context, slug, "/some/route", { accept })).body, home.body, "client-side route");
    assert.equal((await visit(context, slug, "/missing.js", { accept })).status, 404);
    assert.equal((await visit(context, slug, "/%2e%2e/other/index.html", { accept })).status, 400);
    assert.equal((await visit(context, "no-such-site")).status, 404);
  });

  it("only replaces the live site with a newer deployment of the production branch", async () => {
    const { id: first } = await build("html");
    const second = await redeploy(context.db, first);
    const third = await redeploy(context.db, first);
    const preview = await redeploy(context.db, first, "feature");
    const live = async () => (await getProject(context.db, first)).activeDeploymentId;

    await runDeployment(context, third);
    assert.equal(await live(), third);
    await runDeployment(context, second); // Finishes last, but is older
    assert.equal((await inspect(context, second)).deployment.status, "ready");
    assert.equal(await live(), third);
    await runDeployment(context, preview);
    assert.equal(await live(), third);
    assert.equal((await visit(context, preview)).status, 200);
  });

  it("keeps the live site when the site server does not respond", async () => {
    const { id: first } = await build("html");
    const second = await redeploy(context.db, first);
    await runDeployment({ ...context, sitesPort: 1 }, second);
    assertFailedCleanly({ id: second, ...(await inspect(context, second)) }, /site server did not respond$/);
    assert.equal((await visit(context, (await getProject(context.db, first)).slug)).status, 200);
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

it("keeps a site that went live just before the worker was killed", async () => {
  const { id, files } = await build("html");
  await context.db.update(deployments).set({ status: "deploying" }).where(eq(deployments.id, id));
  await recover(context);
  const after = await inspect(context, id);
  assert.equal(after.deployment.status, "ready");
  assert.deepEqual(after.files, files);
});

async function waitForBuild(id: string) {
  for (let i = 0; i < 150; i++) {
    const { deployment } = await inspect(context, id);
    if (deployment.stageTimings.build) return;
    await sleep(200);
  }
  throw new Error("The build did not start");
}
