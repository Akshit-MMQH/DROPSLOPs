import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { type Db, dependencyCaches, deployments, projects, users } from "@dropslop/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestApp, createTestDb, localUser, quotas, sha } from "./helpers.ts";

let db: Db;
let app: FastifyInstance;
let ownerId: string;
const queued: string[] = [];

before(async () => {
  db = await createTestDb("dropslop_test_quotas");
  ownerId = await localUser(db);
  app = createTestApp(db, { queued, limits: { deploymentsPerMinute: 1000 } });
});
after(async () => {
  await app.close();
  await db.$client.end();
});
beforeEach(async () => {
  await db.delete(projects);
  queued.length = 0;
});

const deploy = (repo = "one", target = app) =>
  target.inject({ method: "POST", url: "/deployments", payload: { repoUrl: `https://github.com/a/${repo}` } });
const finish = (values: Partial<typeof deployments.$inferInsert> = {}) =>
  db.update(deployments).set({ status: "ready", finishedAt: new Date(), ...values });

async function assertRefused(message: RegExp, repo?: string) {
  const before = queued.length;
  const answer = await deploy(repo);
  assert.equal(answer.statusCode, 429);
  assert.match(answer.json().error, message);
  assert.equal(queued.length, before, "nothing was queued");
}

test("limits active builds, also for requests at the same moment", async () => {
  const answers = await Promise.all(Array.from({ length: 12 }, () => deploy()));
  assert.equal(answers.filter(({ statusCode }) => statusCode === 202).length, quotas.activeBuilds);
  assert.equal(queued.length, quotas.activeBuilds);
  assert.equal((await db.select().from(projects)).length, 1, "and one project, not twelve");
  await assertRefused(/already have 3 builds/);
  await finish();
  assert.equal((await deploy()).statusCode, 202);
});

test("limits builds and build minutes per day", async () => {
  for (let i = 0; i < quotas.buildsPerDay; i++) {
    assert.equal((await deploy()).statusCode, 202);
    await finish();
  }
  await assertRefused(/used your 5 builds/);
  await db.update(deployments).set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
  assert.equal((await deploy()).statusCode, 202, "a day later");

  const startedAt = new Date(Date.now() - 61 * 60 * 1000).toISOString();
  await finish({ stageTimings: { clone: { startedAt } } });
  await assertRefused(/used your 60 build minutes/);
});

test("limits storage, and counts what the cleanup removed no longer", async () => {
  await deploy();
  await finish({ outputBytes: 60 * 1024 * 1024 });
  const [project] = await db.select().from(projects);
  await db.insert(dependencyCaches).values({
    projectId: project!.id, key: "k", packageManager: "npm", nodeVersion: "v22", lockfileHash: "h",
    bytes: 50 * 1024 * 1024, installMs: 1,
  });
  await assertRefused(/used your 100 MB of storage/);
  assert.equal((await app.inject("/usage")).json().used.storageMb, 110);
  await db.update(deployments).set({ filesDeletedAt: new Date() });
  assert.equal((await deploy()).statusCode, 202);
});

test("limits projects, and deleting one makes room", async () => {
  await deploy("one");
  await finish();
  await deploy("two");
  await assertRefused(/at most 2 projects/, "three");
  const [one, two] = await db.select().from(projects).orderBy(projects.createdAt);
  const remove = (slug: string) => app.inject({ method: "DELETE", url: `/projects/${slug}` });
  assert.equal((await remove(two!.slug)).statusCode, 409, "it is still building");
  await db.update(projects).set({ activeDeploymentId: (await db.select().from(deployments))[0]!.id }).where(eq(projects.id, one!.id));
  assert.equal((await remove(one!.slug)).statusCode, 204);
  assert.equal((await db.select().from(deployments)).length, 1);
  assert.equal((await deploy("three")).statusCode, 202);
});

test("counts each user on their own", async () => {
  const [other] = await db.insert(users).values({ email: "other@example.com" }).returning();
  const [project] = await db.insert(projects).values({ ownerId: other!.id, name: "x", slug: "x", repoUrl: "x" }).returning();
  await db.insert(deployments).values(Array.from({ length: 9 }, () => ({ projectId: project!.id, commitSha: sha, branch: "main" })));
  assert.equal((await deploy()).statusCode, 202);
  assert.deepEqual((await app.inject("/usage")).json().used, {
    activeBuilds: 1, buildsPerDay: 1, buildMinutesPerDay: 0, projects: 1, storageMb: 0,
  });
  assert.equal((await db.select().from(projects).where(eq(projects.ownerId, ownerId))).length, 1);
});

test("limits how often a user can ask", async () => {
  let asked = 0;
  const strict = createTestApp(db, {
    limits: { requestsPerMinute: 6, deploymentsPerMinute: 2 },
    fetchRefs: async () => (asked++, null),
  });
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await deploy("one", strict)).statusCode);
  assert.deepEqual(codes, [422, 422, 429, 429]);
  assert.equal(asked, 2, "GitHub is not asked again");
  const answers = [];
  for (let i = 0; i < 3; i++) answers.push(await strict.inject("/projects"));
  assert.deepEqual(answers.map(({ statusCode }) => statusCode), [200, 200, 429]);
  assert.match(String(answers[2]!.headers["retry-after"]), /^\d+$/);
  await strict.close();
});
