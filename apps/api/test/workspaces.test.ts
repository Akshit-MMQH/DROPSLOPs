import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { type Db, projects, users, type WorkspaceStatus, workspaces } from "@dropslop/db";
import { WORKSPACE_CHANNEL } from "@dropslop/services";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { createTestApp, createTestDb, localUser, sha, workspaceQuotas } from "./helpers.ts";

let db: Db;
let app: FastifyInstance;
let ownerId: string;
/** What the workspace manager is told. */
const announced: string[] = [];
const redis = {
  status: "ready",
  publish: async (channel: string, id: string) => void (channel === WORKSPACE_CHANNEL && announced.push(id)),
} as unknown as Redis;
const fetchRefs = async () => ({ defaultBranch: "main", branches: new Map([["main", sha], ["feature/x", sha]]) });

before(async () => {
  db = await createTestDb("dropslop_test_workspaces");
  ownerId = await localUser(db);
  app = createTestApp(db, { redis, fetchRefs, limits: { workspaceStartsPerMinute: 1000 } });
});
after(async () => {
  await app.close();
  await db.$client.end();
});
beforeEach(async () => {
  await db.delete(workspaces);
  await db.delete(projects);
  await db.insert(projects).values({ ownerId, name: "site", slug: "site", repoUrl: "https://github.com/a/site" });
  announced.length = 0;
});

const create = (payload: object = { project: "site" }, target = app) => target.inject({ method: "POST", url: "/workspaces", payload });
const act = (id: string, action: "stop" | "wake") => app.inject({ method: "POST", url: `/workspaces/${id}/${action}` });
const remove = (id: string) => app.inject({ method: "DELETE", url: `/workspaces/${id}` });
const list = async () => (await app.inject("/workspaces")).json();
/** Stands for the workspace manager, which the API only tells about changes. */
const become = (status: WorkspaceStatus, id?: string) =>
  db.update(workspaces).set({ status, reason: status === "failed" ? "broken" : null }).where(id ? eq(workspaces.id, id) : undefined);

test("creates, stops, wakes and deletes, and tells the manager each time", async () => {
  const created = await create({ project: "site", branch: "feature/x" });
  assert.equal(created.statusCode, 202);
  const { id, ...rest } = created.json();
  assert.deepEqual([rest.project, rest.repoUrl, rest.branch, rest.status], ["site", "https://github.com/a/site", "feature/x", "creating"]);
  assert.deepEqual((await list()).map((workspace: { id: string }) => workspace.id), [id]);

  await become("running");
  assert.equal((await act(id, "stop")).json().status, "sleeping");
  assert.equal((await act(id, "wake")).json().status, "waking");
  assert.equal((await remove(id)).statusCode, 204);
  assert.deepEqual(await list(), []);
  assert.deepEqual(announced, [id, id, id, id]);
  assert.equal((await db.select().from(workspaces))[0]!.status, "deleted", "the manager still has to remove its files");
});

test("refuses what the state does not allow", async () => {
  const { id } = (await create()).json();
  announced.length = 0;
  for (const [status, action] of [
    ["creating", "stop"], ["creating", "wake"], ["running", "wake"], ["sleeping", "stop"], ["waking", "stop"], ["waking", "wake"], ["failed", "stop"],
  ] as const) {
    await become(status);
    assert.equal((await act(id, action)).statusCode, 409, `${action} while ${status}`);
    assert.equal((await list())[0].status, status);
  }
  await become("failed");
  assert.equal((await list())[0].reason, "broken");
  await become("deleted");
  for (const answer of [await act(id, "stop"), await act(id, "wake"), await remove(id), await act("nonsense", "stop")]) {
    assert.equal(answer.statusCode, 404);
  }
  assert.deepEqual(announced, []);
  assert.equal((await act((await create()).json().id, "stop")).statusCode, 409);
});

test("only uses projects and branches that exist", async () => {
  assert.equal((await create({ project: "other" })).statusCode, 404);
  for (const branch of ["nope", "--upload-pack=touch /tmp/x", "main; rm -rf /"]) {
    assert.equal((await create({ project: "site", branch })).statusCode, 422, branch);
  }
  for (const payload of [{}, { project: "site", branch: "" }, { project: "site", image: "x" }]) {
    assert.equal((await create(payload)).statusCode, 400, JSON.stringify(payload));
  }
  const unreachable = createTestApp(db, { redis, fetchRefs: async () => { throw new Error("offline"); } });
  assert.equal((await create(undefined, unreachable)).statusCode, 502);
  await unreachable.close();
  assert.equal((await db.select().from(workspaces)).length, 0);
});

test("limits how many are awake and how many one user has, also for requests at the same moment", async () => {
  const answers = await Promise.all(Array.from({ length: 10 }, () => create()));
  const created = answers.filter(({ statusCode }) => statusCode === 202).map((answer) => answer.json().id as string);
  assert.equal(created.length, workspaceQuotas.awake);
  assert.match(answers.find(({ statusCode }) => statusCode === 429)!.json().error, /Only 2 workspaces can be awake/);

  await become("running");
  await act(created[0]!, "stop");
  const third = (await create()).json().id as string;
  assert.equal((await act(created[0]!, "wake")).statusCode, 429, "two others are awake");
  assert.equal((await list()).find((workspace: { id: string }) => workspace.id === created[0]).status, "sleeping");

  await become("sleeping");
  const woken = await Promise.all([...created, third].map((id) => act(id, "wake")));
  assert.deepEqual(woken.map(({ statusCode }) => statusCode).sort(), [202, 202, 429]);

  await become("sleeping");
  const fourth = await create();
  assert.deepEqual([fourth.statusCode, fourth.json().error], [429, "You can have at most 3 workspaces. Delete one to make room."]);
  await remove(third);
  assert.equal((await create()).statusCode, 202, "deleted ones do not count");
});

test("counts the workspaces of everyone as awake", async () => {
  const [other] = await db.insert(users).values({ email: "other@example.com" }).returning();
  await db.insert(workspaces).values([1, 2].map(() => ({ ownerId: other!.id, repoUrl: "x", branch: "main" })));
  assert.equal((await create()).statusCode, 429);
  assert.deepEqual(await list(), [], "but shows only your own");
});

test("keeps a project while it has workspaces", async () => {
  const { id } = (await create()).json();
  const removeProject = () => app.inject({ method: "DELETE", url: "/projects/site" });
  const refused = await removeProject();
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /Delete them first/);
  await remove(id);
  assert.equal((await removeProject()).statusCode, 204);
  const [left] = await db.select().from(workspaces);
  assert.deepEqual([left!.status, left!.projectId], ["deleted", null], "the manager can still find what to remove");
});

test("limits how often workspaces are started", async () => {
  const limited = createTestApp(db, { redis, fetchRefs });
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await create({ project: "other" }, limited)).statusCode);
  assert.deepEqual(codes.slice(9), [404, 429, 429]);
  await limited.close();
});
