import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadEnv } from "@dropslop/config";
import { BUILDER_IMAGE, Container, docker, removeContainers } from "@dropslop/containers";
import { createDb, type Db, runMigrations, users, type WorkspaceStatus, workspaces } from "@dropslop/db";
import { eq } from "drizzle-orm";
import { Box, listBoxes, type WorkspaceLimits } from "../src/box.ts";
import type { ManagerContext } from "../src/manager.ts";

// Tests have databases, labels and a proxy of their own, so they never touch real workspaces and can
// run next to `pnpm dev`. Each test file has its own proxy, which also serves the repositories.
const proxyOf = (name: string) => `dropslop-test-proxy-${name.split("_")[0]}`;
export const limits: WorkspaceLimits = { cpus: 1, memoryMb: 512, diskMb: 60, maxHours: 1 };

export const cloneUrls = {
  normal: (repoUrl: string) => `git://workspace-proxy/${repoUrl}`,
  /** Accepts the connection and never answers, like a clone that takes very long. */
  hanging: () => "git://workspace-proxy:9419/never",
};

const databaseOf = (name: string) => `dropslop_test_workspaces_${name}`;
const databaseUrl = (name: string) => {
  const url = new URL(loadEnv(["DATABASE_URL"]).DATABASE_URL);
  url.pathname = databaseOf(name);
  return url.href;
};

/** Everything a manager needs. Also used by run-manager.ts, in a process of its own. */
export function createContext(name: string, clone: keyof typeof cloneUrls = "normal"): ManagerContext {
  return {
    db: createDb(databaseUrl(name)),
    limits,
    managerId: `test-${name}`,
    proxy: proxyOf(name),
    cloneUrl: cloneUrls[clone],
    // Much more often would keep Docker so busy with measuring that everything else becomes slow.
    times: { compareMs: 3000 },
  };
}

async function administrate(...statements: string[]) {
  const admin = createDb(loadEnv(["DATABASE_URL"]).DATABASE_URL);
  for (const statement of statements) await admin.$client.query(statement);
  await admin.$client.end();
}

/** A context with an empty database, and without leftovers of an earlier run. */
export async function setUp(name: string): Promise<ManagerContext> {
  await administrate(`drop database if exists ${databaseOf(name)} with (force)`, `create database ${databaseOf(name)}`);
  const context = createContext(name);
  await runMigrations(context.db);
  await removeBoxes(context);
  return context;
}

export async function tearDown(context: ManagerContext) {
  await removeBoxes(context);
  await context.db.$client.end();
  await administrate(`drop database ${databaseOf(context.managerId.replace("test-", ""))} with (force)`);
}

async function removeBoxes({ managerId }: ManagerContext) {
  const { containers, networks, volumes } = await listBoxes(managerId);
  for (const id of new Set([...containers, ...networks, ...volumes])) {
    await new Box(id, managerId).remove({ volume: true });
  }
}

/** With a token, it also is the relay for a gateway. Returns the port of that on this machine. */
export async function startProxy(name: string, { relayToken }: { relayToken?: string } = {}): Promise<number | null> {
  const proxy = proxyOf(name);
  await stopProxy(name);
  const relay = relayToken
    ? [`--network=${proxy}`, "--network-alias=workspace-relay", "--publish=127.0.0.1::3129", `--env=RELAY_TOKEN=${relayToken}`]
    : [];
  if (relayToken) await docker(["network", "create", proxy]);
  const fixtures = fileURLToPath(new URL("../../worker/test/", import.meta.url));
  await docker([
    "run", "--detach", "--rm", "--init", `--name=${proxy}`, ...relay,
    `--volume=${fixtures}fixtures:/fixtures:ro`,
    `--volume=${fixtures}serve-fixtures.sh:/serve.sh:ro`,
    BUILDER_IMAGE, "sh", "-c",
    `node ${relayToken ? "--import=/opt/relay.mjs" : ""} /opt/proxy.mjs & node -e 'require(\"net\").createServer(() => {}).listen(9419)' & exec sh /serve.sh`,
  ]);
  await docker(["exec", proxy, "sh", "-c", "for i in $(seq 100); do test -f /tmp/ready && exit; sleep 0.1; done; exit 1"]);
  return relayToken ? Number((await docker(["port", proxy, "3129"])).split(":").at(-1)) : null;
}
export async function stopProxy(name: string) {
  const proxy = proxyOf(name);
  await removeContainers([proxy]);
  const networks = await docker(["network", "ls", "--quiet", `--filter=name=^${proxy}$`]);
  if (networks) await docker(["network", "rm", proxy]);
}

export async function addWorkspace(db: Db, repo = "html", values: Partial<typeof workspaces.$inferInsert> = {}) {
  const [user] = await db.insert(users).values({ email: `${crypto.randomUUID()}@example.com` }).returning();
  const [workspace] = await db
    .insert(workspaces)
    .values({ ownerId: user!.id, repoUrl: repo, branch: "master", ...values })
    .returning();
  return workspace!.id;
}

export async function read(db: Db, id: string) {
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, id));
  return workspace!;
}

export async function waitFor<T>(what: string, check: () => Promise<T | false | null | undefined>, seconds = 90): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await sleep(100);
  }
  throw new Error(`Waited ${seconds} seconds for this: ${what}`);
}

export const waitForStatus = (db: Db, id: string, status: WorkspaceStatus) =>
  waitFor(`${id} is ${status}`, async () => {
    const workspace = await read(db, id);
    if (workspace.status === "failed" && status !== "failed") throw new Error(`The workspace failed: ${workspace.reason}`);
    return workspace.status === status && workspace;
  });

/** What Docker has for this workspace: some of "container", "network" and "volume". */
export async function contents({ managerId }: ManagerContext, id: string): Promise<string[]> {
  const { containers, networks, volumes } = await listBoxes(managerId);
  return [containers.has(id) && "container", networks.has(id) && "network", volumes.has(id) && "volume"].filter((name) => name !== false);
}

/** The container of a workspace, to do things in it like its user would. */
export const inside = ({ managerId }: ManagerContext, id: string) => new Container(new Box(id, managerId).name);

export async function shell(context: ManagerContext, id: string, command: string): Promise<string> {
  const output = await inside(context, id).read(["sh", "-c", command]);
  if (output === null) throw new Error(`This failed in the workspace: ${command}`);
  return output.trim();
}

export const containerId = (context: ManagerContext, id: string) =>
  docker(["container", "inspect", "--format={{.Id}}", inside(context, id).name]);
