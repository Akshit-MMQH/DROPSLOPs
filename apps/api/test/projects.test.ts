import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Db, deployments, projects } from "@dropslop/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ProjectListItem } from "../src/views.ts";
import { createTestApp, createTestDb, localUser, sha } from "./helpers.ts";

let db: Db;
let app: FastifyInstance;
let ownerId: string;

before(async () => {
  db = await createTestDb("dropslop_test_projects");
  ownerId = await localUser(db);
  app = createTestApp(db);
});
after(async () => {
  await app.close();
  await db.$client.end();
});

test("lists what is live next to a newer deployment that is not", async () => {
  const [project] = await db.insert(projects).values({ ownerId, name: "site", slug: "site", repoUrl: "x" }).returning();
  const add = async (minutesAgo: number, values: Partial<typeof deployments.$inferInsert>) => {
    const createdAt = new Date(Date.now() - minutesAgo * 60_000);
    const row = { projectId: project!.id, commitSha: sha, branch: "main", createdAt, ...values };
    return (await db.insert(deployments).values(row).returning())[0]!.id;
  };
  const list = async () => (await app.inject("/projects")).json() as ProjectListItem[];

  const first = await add(3, { status: "ready" });
  assert.deepEqual([(await list())[0]!.latest!.id, (await list())[0]!.live], [first, null], "ready is not yet live");

  await db.update(projects).set({ activeDeploymentId: first }).where(eq(projects.id, project!.id));
  const failed = await add(1, { status: "failed", errorReason: "The build failed" });
  const [item, ...others] = await list();
  assert.equal(others.length, 0);
  assert.deepEqual([item!.latest!.id, item!.latest!.isLive], [failed, false]);
  assert.deepEqual([item!.live!.id, item!.live!.isLive, item!.live!.url], [first, true, item!.url]);
});
