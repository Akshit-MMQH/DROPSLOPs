import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { checkLaunch, launchKeys, loadEnv } from "@dropslop/config";
import { buildLogs, createDb, deployments, projects, runMigrations, sessions, users } from "@dropslop/db";
import { createStorage, ensureBucket, serviceKeys } from "@dropslop/services";
import { createBackup, lastBackup } from "./backup.ts";
import { readManifest, restoreBackup } from "./restore.ts";
import { addKeys, createSettings } from "./stack.ts";
import { tunnelConfig } from "./tunnel.ts";

const DATABASE = "dropslop_test_backup";
const BUCKET = "artifacts-test-backup";
const env = loadEnv(serviceKeys);
const storage = createStorage(env);
const directory = mkdtempSync(join(tmpdir(), "dropslop-backup-"));
const url = new URL(env.DATABASE_URL);
const admin = createDb(url.href);
url.pathname = DATABASE;
const source = { databaseUrl: url.href, storage, bucket: BUCKET, encryptionKey: randomBytes(32).toString("base64") };

const query = async <T>(run: (db: ReturnType<typeof createDb>) => Promise<T>) => {
  const db = createDb(url.href);
  try {
    return await run(db);
  } finally {
    await db.$client.end();
  }
};
const dropAll = async () => {
  const { rows } = await admin.$client.query("select datname from pg_database where datname like $1", [`${DATABASE}%`]);
  for (const { datname } of rows) await admin.$client.query(`drop database "${datname}" with (force)`);
};
const list = async () => (await storage.send(new ListObjectsV2Command({ Bucket: BUCKET }))).Contents?.map(({ Key }) => Key!) ?? [];
const empty = async () => {
  for (const Key of await list()) await storage.send(new DeleteObjectCommand({ Bucket: BUCKET, Key }));
};

before(async () => {
  await dropAll();
  await admin.$client.query(`create database ${DATABASE}`);
  await ensureBucket(storage, BUCKET);
  await empty();
});
after(async () => {
  await dropAll();
  await empty();
  await admin.$client.end();
  storage.destroy();
  rmSync(directory, { recursive: true, force: true });
});

test("restores exactly what was backed up, after everything was lost", async () => {
  const picture = randomBytes(300_000);
  const { siteId, otherId } = await query(async (db) => {
    await runMigrations(db);
    const [user] = await db.insert(users).values({ githubId: 1, githubLogin: "alice" }).returning();
    await db.insert(sessions).values({ tokenHash: "h", userId: user!.id, expiresAt: new Date() });
    const [project] = await db.insert(projects).values({ ownerId: user!.id, name: "x", slug: "x", repoUrl: "x" }).returning();
    const deployment = { projectId: project!.id, commitSha: "a".repeat(40), branch: "main", status: "ready" as const };
    const [site, other] = await db.insert(deployments).values([deployment, deployment]).returning();
    await db.update(projects).set({ activeDeploymentId: site!.id });
    await db.insert(buildLogs).values({ deploymentId: site!.id, seq: 1, message: "ünïcode ✓" });
    return { siteId: site!.id, otherId: other!.id };
  });
  const long = `deployments/${siteId}/${"folder/".repeat(30)}ü.png`;
  const put = (Key: string, Body: string | Buffer, ContentType: string) =>
    storage.send(new PutObjectCommand({ Bucket: BUCKET, Key, Body, ContentType }));
  await put(`deployments/${siteId}/index.html`, "<h1>Hello</h1>", "text/html");
  await put(long, picture, "image/png");
  await put("cache/x/y.tar", "not needed", "application/x-tar");

  const folder = await createBackup(source, directory, 3);
  assert.ok(Math.abs(lastBackup(directory) - Date.now()) < 60_000);
  const manifest = await readManifest(folder);
  assert.equal(manifest.siteFiles, 2);
  assert.ok(!readFileSync(join(folder, "manifest.json"), "utf8").includes(source.encryptionKey));

  await query((db) => db.delete(users));
  await empty();
  const { before, files, missing } = await restoreBackup(folder, source);
  assert.deepEqual([files, missing], [1, 1]);

  await query(async (db) => {
    const rows = await db.select().from(deployments);
    assert.equal(rows.length, 2);
    assert.equal(rows.find(({ id }) => id === siteId)?.filesDeletedAt, null);
    assert.ok(rows.find(({ id }) => id === otherId)?.filesDeletedAt, "it had no files in the backup");
    assert.equal((await db.select().from(projects))[0]?.activeDeploymentId, siteId);
    assert.equal((await db.select().from(buildLogs))[0]?.message, "ünïcode ✓");
    assert.equal((await db.select().from(users))[0]?.githubLogin, "alice");
    assert.equal((await db.select().from(sessions)).length, 0, "everyone has to sign in again");
    await runMigrations(db); // Knows that they have already run
  });
  assert.deepEqual((await list()).sort(), [`deployments/${siteId}/index.html`, long].sort());
  const restored = await storage.send(new GetObjectCommand({ Bucket: BUCKET, Key: long }));
  assert.equal(restored.ContentType, "image/png");
  assert.ok(picture.equals(await restored.Body!.transformToByteArray()));
  const { rows } = await admin.$client.query("select 1 from pg_database where datname = $1", [before]);
  assert.equal(rows.length, 1, "the database from before is kept");
});

test("does not restore a damaged or incomplete backup", async () => {
  const folder = await createBackup(source, directory, 3, new Date("2030-01-01"));
  appendFileSync(join(folder, "sites.tar"), "x");
  await assert.rejects(readManifest(folder), /sites\.tar is damaged/);
  await assert.rejects(readManifest(directory), /not a complete backup/);
  const broken = { ...source, bucket: "no-such-bucket" };
  await assert.rejects(createBackup(broken, directory, 3, new Date("2031-01-01")));
  assert.ok(!readdirSync(directory).some((name) => name.startsWith("2031")), "nothing is left of a failed backup");
});

test("keeps the newest backups", async () => {
  await createBackup(source, directory, 3, new Date("2032-01-01"));
  await createBackup(source, directory, 2, new Date("2033-01-01"));
  assert.deepEqual(readdirSync(directory), ["2032-01-01T000000Z", "2033-01-01T000000Z"]);
  assert.ok(existsSync(join(directory, "2033-01-01T000000Z", "database.dump")));
});

test("creates settings that are ready to go public", () => {
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  const read = (text: string): Record<string, string> => Object.fromEntries(text.split("\n").filter((line) => /^[A-Z]/.test(line)).map((line) => line.split(/=(.*)/s).slice(0, 2)));
  const [first, second] = [read(createSettings(example)), read(createSettings(example))];
  assert.ok(!Object.values(first).some((value) => value.includes("change-me")));
  assert.equal(new URL(first.DATABASE_URL!).password, first.POSTGRES_PASSWORD);
  assert.equal(new URL(first.REDIS_URL!).password, first.REDIS_PASSWORD);
  for (const name of ["POSTGRES_PASSWORD", "REDIS_PASSWORD", "S3_SECRET_KEY", "ENCRYPTION_KEY", "WORKSPACE_RELAY_TOKEN"]) {
    assert.ok(first[name]!.length >= 44 && first[name] !== second[name], name);
  }
  const live = {
    ...first, DASHBOARD_URL: "https://dash.example.com", SITES_URL: "https://example.net",
    GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "s".repeat(40), ALLOWED_GITHUB_USERS: "alice",
  };
  assert.ok(checkLaunch(loadEnv(launchKeys, live)).isPublic);
  assert.throws(() => checkLaunch(loadEnv(launchKeys, { ...live, ...read(example.replace(/^(DASH|SITES_U|GITHUB|ALLOWED).*$/gm, "")) })), /random password/);
});

test("adds only the keys that are missing", () => {
  const key = "k".repeat(43);
  const old = `A=1\r\nENCRYPTION_KEY=${key}=\r\nB=2\r\n`;
  const { env, added } = addKeys(old);
  assert.deepEqual(added, ["WORKSPACE_RELAY_TOKEN"]);
  assert.ok(env.startsWith(old.trimEnd()), "everything else stays as it is");
  assert.match(env, /^WORKSPACE_RELAY_TOKEN=[0-9a-f]{64}$/m);
  assert.deepEqual(addKeys(env), { env, added: [] });
  assert.match(addKeys("WORKSPACE_RELAY_TOKEN=\nENCRYPTION_KEY=x").env, /^WORKSPACE_RELAY_TOKEN=[0-9a-f]{64}\nENCRYPTION_KEY=x$/);
  assert.deepEqual(addKeys("", { ENCRYPTION_KEY: "x", WORKSPACE_RELAY_TOKEN: "y" }), { env: "", added: [] });
});

test("routes the dashboard and all sites through the tunnel", () => {
  const config = tunnelConfig(
    { dashboard: new URL("https://dash.example.com"), sites: new URL("https://example.net") },
    { tunnelId: "abc", credentials: "C:\\Users\\a\\abc.json", webPort: 3000, sitesPort: 4002, gatewayPort: 4004 },
  );
  assert.match(config, /credentials-file: "C:\\\\Users\\\\a\\\\abc\.json"/);
  // The first rule that fits is used.
  assert.match(config, /ingress:\n {2}- hostname: "dash\.example\.com"\n {4}path: "\^\/workspace-socket\/"\n {4}service: "http:\/\/127\.0\.0\.1:4004"/);
  assert.match(config, /- hostname: "dash\.example\.com"\n {4}service: "http:\/\/127\.0\.0\.1:3000"/);
  assert.match(config, /- hostname: "\*\.example\.net"\n {4}service: "http:\/\/127\.0\.0\.1:4002"/);
  assert.match(config, /- service: http_status:404\n$/);
});
