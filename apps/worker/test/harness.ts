import { fileURLToPath } from "node:url";
import { allKeys, loadEnv } from "@dropslop/config";
import { buildLogs, createDb, type Db, deployments, projects, runMigrations, users } from "@dropslop/db";
import { createRedis, createStorage, ensureBucket } from "@dropslop/services";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { asc, eq } from "drizzle-orm";
import { BUILDER_IMAGE, docker, type Limits } from "../src/container.ts";
import type { PipelineContext } from "../src/pipeline.ts";

// Tests have their own database, bucket and worker id, so they never touch development data
// and can run next to `pnpm dev`.
const DATABASE = "dropslop_test";
const BUCKET = "artifacts-test";
const REPOS = "dropslop-test-repos";

export const limits: Limits = { timeoutSeconds: 240, cpus: 2, memoryMb: 1024, diskMb: 512, outputMb: 10 };

/** The context for one test. Each gets its own worker id, because tests run at the same time. */
export function createContext(workerId: string, overrides: Partial<Limits> = {}): PipelineContext {
  const env = loadEnv(allKeys);
  const url = new URL(env.DATABASE_URL);
  url.pathname = DATABASE;
  return {
    db: createDb(url.href),
    redis: createRedis(env.REDIS_URL),
    storage: { client: createStorage(env), bucket: BUCKET },
    limits: { ...limits, ...overrides },
    workerId: `test-${workerId}`,
    cloneUrl: (repoUrl) => repoUrl,
  };
}

export async function closeContext({ db, redis, storage }: PipelineContext) {
  redis.disconnect();
  storage.client.destroy();
  await db.$client.end();
}

export async function setUp(context: PipelineContext) {
  const admin = createDb(loadEnv(["DATABASE_URL"]).DATABASE_URL);
  await admin.$client.query(`drop database if exists ${DATABASE} with (force)`);
  await admin.$client.query(`create database ${DATABASE}`);
  await admin.$client.end();
  await runMigrations(context.db);
  await ensureBucket(context.storage.client, BUCKET);

  await tearDownRepos();
  const directory = fileURLToPath(new URL(".", import.meta.url));
  await docker([
    "run", "--detach", "--rm", `--name=${REPOS}`, "--network=dropslop-builds",
    `--volume=${directory}fixtures:/fixtures:ro`,
    `--volume=${directory}serve-fixtures.sh:/serve.sh:ro`,
    BUILDER_IMAGE, "sh", "/serve.sh",
  ]);
  await docker(["exec", REPOS, "sh", "-c", "for i in $(seq 100); do test -f /tmp/ready && exit; sleep 0.1; done; exit 1"]);
}

export async function tearDownRepos() {
  await docker(["rm", "--force", REPOS]).catch(() => {});
}

export async function createDeployment(db: Db, fixture: string): Promise<string> {
  const unique = crypto.randomUUID();
  const commitSha = await docker(["exec", REPOS, "cat", `/tmp/repos/${fixture}.sha`]);
  const [user] = await db.insert(users).values({ email: `${unique}@example.com` }).returning();
  const [project] = await db
    .insert(projects)
    .values({ ownerId: user!.id, name: fixture, slug: unique, repoUrl: `git://${REPOS}/${fixture}` })
    .returning();
  const [deployment] = await db
    .insert(deployments)
    .values({ projectId: project!.id, commitSha, branch: "main" })
    .returning();
  return deployment!.id;
}

/** Everything a test may want to check about a finished deployment. */
export async function inspect({ db, storage }: PipelineContext, id: string) {
  const [deployment] = await db.select().from(deployments).where(eq(deployments.id, id));
  const logs = await db.select().from(buildLogs).where(eq(buildLogs.deploymentId, id)).orderBy(asc(buildLogs.seq));
  const prefix = `deployments/${id}/`;
  const list = await storage.client.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: prefix }));
  return {
    deployment: deployment!,
    log: logs.map((line) => line.message).join("\n"),
    files: (list.Contents ?? []).map((object) => object.Key!.slice(prefix.length)).sort(),
    containers: await docker(["ps", "-aq", `--filter=name=dropslop-build-${id}`]),
  };
}

export async function readFile({ storage }: PipelineContext, id: string, path: string) {
  const object = await storage.client.send(
    new GetObjectCommand({ Bucket: storage.bucket, Key: `deployments/${id}/${path}` }),
  );
  return { type: object.ContentType, text: await object.Body!.transformToString() };
}
