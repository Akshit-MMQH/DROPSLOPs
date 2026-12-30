import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { type Db, environmentVariables, projects, users } from "@dropslop/db";
import { createVault, variableContext } from "@dropslop/services";
import Fastify from "fastify";
import { variableRoutes } from "../src/variables.ts";
import { createViews } from "../src/views.ts";
import { createTestDb } from "./database.ts";

const vault = createVault(randomBytes(32).toString("base64"));
const app = Fastify();
let db: Db;
let projectId: string;

before(async () => {
  db = await createTestDb("dropslop_test_variables");
  const [user] = await db.insert(users).values({ email: "a@example.com" }).returning();
  const [project] = await db
    .insert(projects)
    .values({ ownerId: user!.id, name: "x", slug: "x", repoUrl: "x" })
    .returning();
  projectId = project!.id;
  variableRoutes(app, db, vault);
  const views = createViews(db, 4002);
  app.get("/projects/:slug", (request) => views.project((request.params as { slug: string }).slug));
});
after(async () => {
  await app.close();
  await db.$client.end();
});

const put = (name: string, payload: object, slug = "x") =>
  app.inject({ method: "PUT", url: `/projects/${slug}/variables/${name}`, payload });

test("saves values encrypted and never returns them", async () => {
  const value = "a very secret value";
  const saved = await put("TOKEN", { value });
  assert.deepEqual([saved.statusCode, saved.body], [204, ""]);

  const [row] = await db.select().from(environmentVariables);
  assert.ok(!JSON.stringify(row).includes(value));
  assert.equal(vault.decrypt(row!.encryptedValue, variableContext(projectId, "TOKEN")), value);

  const project = await app.inject("/projects/x");
  assert.deepEqual(Object.keys(project.json().variables[0]), ["name", "updatedAt"]);
  assert.ok(!project.body.includes(value) && !project.body.includes(row!.encryptedValue));
  assert.equal((await app.inject("/projects/x/variables/TOKEN")).statusCode, 404, "there is no way to read one");
});

test("replaces and deletes values", async () => {
  await put("A", { value: "one" });
  await put("A", { value: "two" });
  const names = async () => (await app.inject("/projects/x")).json().variables.map((v: { name: string }) => v.name);
  assert.deepEqual(await names(), ["A", "TOKEN"]);
  assert.equal((await app.inject({ method: "DELETE", url: "/projects/x/variables/A" })).statusCode, 204);
  assert.deepEqual(await names(), ["TOKEN"]);
});

test("rejects bad names and values without repeating the value", async () => {
  for (const name of ["1A", "A-B", "path", "HTTPS_PROXY"]) assert.equal((await put(name, { value: "x" })).statusCode, 400, name);
  for (const payload of [{ value: "" }, { value: "x\0" }, { value: 1234567 }, { value: "x", other: "hunter2" }, {}]) {
    const response = await put("B", payload);
    assert.equal(response.statusCode, 400);
    assert.ok(!/hunter2|1234567/.test(response.body));
  }
  assert.equal((await put("B", { value: "x" }, "nope")).statusCode, 404);
});
