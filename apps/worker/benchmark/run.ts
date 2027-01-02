// Compares builds without and with the dependency cache: pnpm benchmark [--runs 10] [--repo <url>]
//
// Runs the real pipeline on a public repository: real containers, downloads, storage and stage times.
// It has its own database and bucket, so it leaves the dashboard alone. Results go to /benchmarks.
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DeleteBucketCommand, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { loadEnv } from "@dropslop/config";
import { createDb, dependencyCaches, deployments, projects, runMigrations, users } from "@dropslop/db";
import {
  createRedis,
  createSiteServer,
  createStorage,
  createVault,
  ensureBucket,
  fetchRefs,
  logStreamKey,
  parseGitHubUrl,
  serviceKeys,
} from "@dropslop/services";
import { eq } from "drizzle-orm";
import { BUILDER_IMAGE, docker } from "@dropslop/containers";
import { type PipelineContext, runDeployment } from "../src/pipeline.ts";
import { summarize } from "./statistics.ts";

const DATABASE = "dropslop_benchmark";
const BUCKET = "artifacts-benchmark";

const { values: options } = parseArgs({
  options: {
    runs: { type: "string", default: "10" },
    repo: { type: "string", default: "https://github.com/xyflow/vite-react-flow-template" },
  },
});
const runs = Number(options.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a whole number above 0");
const repo = parseGitHubUrl(options.repo);
if (!repo) throw new Error("--repo must look like https://github.com/owner/repo");

const env = loadEnv([
  ...serviceKeys,
  "ENCRYPTION_KEY",
  "BUILD_TIMEOUT_SECONDS",
  "BUILD_CPUS",
  "BUILD_MEMORY_MB",
  "BUILD_DISK_MB",
  "MAX_OUTPUT_MB",
  "MAX_CACHE_MB",
  "BUILD_RUNTIME",
]);
const refs = await fetchRefs(repo);
const branch = refs?.defaultBranch;
const commitSha = branch && refs.branches.get(branch);
if (!commitSha) throw new Error("The repository was not found, or is empty");

const admin = createDb(env.DATABASE_URL);
await admin.$client.query(`drop database if exists ${DATABASE} with (force)`);
await admin.$client.query(`create database ${DATABASE}`);
const url = new URL(env.DATABASE_URL);
url.pathname = DATABASE;
const db = createDb(url.href);
await runMigrations(db);
const redis = createRedis(env.REDIS_URL);
const client = createStorage(env);
await ensureBucket(client, BUCKET);
const sites = createSiteServer({ db, storage: client, bucket: BUCKET });
sites.listen(0, "127.0.0.1");
await once(sites, "listening");

const limits = {
  timeoutSeconds: env.BUILD_TIMEOUT_SECONDS,
  cpus: env.BUILD_CPUS,
  memoryMb: env.BUILD_MEMORY_MB,
  diskMb: env.BUILD_DISK_MB,
  outputMb: env.MAX_OUTPUT_MB,
  cacheMb: env.MAX_CACHE_MB,
  runtime: env.BUILD_RUNTIME,
};
const context: PipelineContext = {
  db,
  redis,
  storage: { client, bucket: BUCKET },
  limits,
  vault: createVault(env.ENCRYPTION_KEY),
  sitesPort: (sites.address() as AddressInfo).port,
  sitesDomain: "localhost",
  workerId: "benchmark",
};
const [user] = await db.insert(users).values({ email: "benchmark@dropslop.invalid" }).returning();
const [project] = await db
  .insert(projects)
  .values({ ownerId: user!.id, name: repo.name, slug: "benchmark", repoUrl: repo.url, productionBranch: branch! })
  .returning();

/** Another build at the same time would compete for the processor and the network. */
const otherBuilds = () => docker(["ps", "-q", "--filter=label=dropslop.worker"]);

interface Run {
  /** Seconds from the start of the first stage to the end of the last one. */
  total: number;
  install: number;
}

/** One deployment. `expected` makes sure that it measures what it is meant to. */
async function measure(expected: "miss" | "hit"): Promise<Run> {
  while (await otherBuilds()) {
    console.log("Waiting for another build to finish");
    await sleep(2000);
  }
  if (expected === "miss") await db.delete(dependencyCaches);
  const [created] = await db
    .insert(deployments)
    .values({ projectId: project!.id, commitSha: commitSha!, branch: branch! })
    .returning();
  const id = created!.id;
  await runDeployment(context, id);
  await redis.del(logStreamKey(id));
  const [done] = await db.select().from(deployments).where(eq(deployments.id, id));
  if (done?.status !== "ready") throw new Error(`The build failed: ${done?.errorReason}`);
  if (done.cache?.status !== expected) throw new Error(`Expected a cache ${expected}, got ${done.cache?.status}`);
  const { clone, install, activate } = done.stageTimings;
  const seconds = (from?: string, to?: string) => (Date.parse(to!) - Date.parse(from!)) / 1000;
  return {
    total: seconds(clone?.startedAt, activate?.finishedAt),
    install: seconds(install?.startedAt, install?.finishedAt),
  };
}

const cold: Run[] = [];
const cached: Run[] = [];
try {
  console.log(`${repo.url} at ${commitSha.slice(0, 7)}: one warm-up, then ${runs} cold and ${runs} cached builds`);
  await measure("miss");
  await measure("hit");
  // Taking turns spreads a slow moment of the network or this computer over both.
  for (let run = 1; run <= runs; run++) {
    const a = await measure("miss");
    const b = await measure("hit");
    cold.push(a);
    cached.push(b);
    console.log(`${String(run).padStart(3)}  cold ${a.total.toFixed(1)}s  cached ${b.total.toFixed(1)}s`);
  }
  save();
} finally {
  sites.close();
  sites.closeAllConnections();
  redis.disconnect();
  await db.$client.end();
  await admin.$client.query(`drop database if exists ${DATABASE} with (force)`);
  await admin.$client.end();
  for (;;) {
    const { Contents = [] } = await client.send(new ListObjectsV2Command({ Bucket: BUCKET }));
    if (Contents.length === 0) break;
    await Promise.all(Contents.map(({ Key }) => client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key }))));
  }
  await client.send(new DeleteBucketCommand({ Bucket: BUCKET }));
  client.destroy();
}

function save() {
  const summary = {
    total: { cold: summarize(cold.map((run) => run.total)), cached: summarize(cached.map((run) => run.total)) },
    install: { cold: summarize(cold.map((run) => run.install)), cached: summarize(cached.map((run) => run.install)) },
  };
  const date = new Date().toISOString();
  const result = {
    date,
    repository: repo!.url,
    commit: commitSha,
    runs,
    unit: "seconds",
    percentiles: "linear interpolation between the closest runs",
    limits: { cpus: limits.cpus, memoryMb: limits.memoryMb },
    builder: BUILDER_IMAGE,
    summary,
    measurements: { cold, cached },
  };

  const row = (name: string, { cold, cached }: (typeof summary)["total"]) =>
    [
      `| ${name}, median | ${cold.median.toFixed(1)}s | ${cached.median.toFixed(1)}s | ${change(cold.median, cached.median)} |`,
      `| ${name}, p95 | ${cold.p95.toFixed(1)}s | ${cached.p95.toFixed(1)}s | ${change(cold.p95, cached.p95)} |`,
    ].join("\n");
  const change = (before: number, after: number) => `${((1 - after / before) * 100).toFixed(0)}%`;
  const report = `# Cold and cached builds of ${repo!.name}

${date.slice(0, 10)}, ${repo!.url} at \`${commitSha!.slice(0, 7)}\`, ${runs} runs each, taking turns, after one warm-up.
Build containers had ${limits.cpus} CPUs and ${limits.memoryMb} MB of memory.

| | Cold | Cached | Less time |
| --- | --- | --- | --- |
${row("Whole deployment", summary.total)}
${row("Install stage", summary.install)}

Cold builds include saving the cache, and cached builds include restoring it. Percentiles interpolate
between the closest runs, so with ${runs} runs the p95 mostly depends on the slowest one or two.

| Run | Cold total | Cached total | Cold install | Cached install |
| --- | --- | --- | --- | --- |
${cold
  .map((a, index) => {
    const b = cached[index]!;
    return `| ${index + 1} | ${[a.total, b.total, a.install, b.install].map((value) => `${value.toFixed(2)}s`).join(" | ")} |`;
  })
  .join("\n")}
`;
  const directory = fileURLToPath(new URL("../../../benchmarks", import.meta.url));
  mkdirSync(directory, { recursive: true });
  const name = `${directory}/${date.slice(0, 19).replaceAll(":", "")}-${repo!.name}`;
  writeFileSync(`${name}.json`, `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(`${name}.md`, report);
  console.log(`\n${report}\nSaved to ${name}.md and .json`);
}
