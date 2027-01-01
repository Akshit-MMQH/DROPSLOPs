import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { workspaces } from "@dropslop/db";
import { transition } from "@dropslop/services";
import { listBoxes } from "../src/box.ts";
import type { ManagerContext } from "../src/manager.ts";
import { addWorkspace, containerId, contents, read, setUp, shell, startProxy, stopProxy, tearDown, waitFor, waitForStatus } from "./harness.ts";

const running = new Set<ChildProcess>();

async function startManager(name: string, clone = "normal", env = process.env) {
  const child = fork(fileURLToPath(new URL("run-manager.ts", import.meta.url)), [name, clone], { env });
  running.add(child);
  await Promise.race([once(child, "message"), once(child, "exit")]);
  return child;
}

async function kill(child: ChildProcess) {
  child.kill("SIGKILL");
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  running.delete(child);
}

/** Every difference between what the database says and what Docker has. */
async function differences({ db, managerId }: ManagerContext): Promise<string[]> {
  const { containers, networks, volumes } = await listBoxes(managerId);
  const rows = await db.select().from(workspaces);
  const known = new Set(rows.map(({ id }) => id));
  const unknown = [...containers, ...networks, ...volumes].filter((id) => !known.has(id)).map((id) => `unknown ${id}`);
  return rows
    .flatMap(({ id, status }) => [
      ...(status === "creating" || status === "waking" ? [`still ${status}`] : []),
      ...(containers.has(id) !== (status === "running") ? [`${status}, container: ${containers.has(id)}`] : []),
      ...(networks.has(id) !== (status === "running") ? [`${status}, network: ${networks.has(id)}`] : []),
      ...(volumes.has(id) !== (status !== "deleted") ? [`${status}, volume: ${volumes.has(id)}`] : []),
    ])
    .concat(unknown);
}

/** Waits until nothing differs, and makes sure that it stays like that. A late container would show up now. */
async function settle(context: ManagerContext) {
  let last: string[] = [];
  await waitFor("the database and Docker to match", async () => (last = await differences(context)).length === 0).catch((error) => {
    throw new Error(`${error.message}. Differences: ${last.join("; ")}`);
  });
  for (let i = 0; i < 8; i++) {
    await sleep(500);
    assert.deepEqual(await differences(context), [], "nothing appears later");
  }
}

before(() => startProxy("kill"));
after(async () => {
  for (const child of running) child.kill("SIGKILL");
  await stopProxy("kill");
});

describe("killing the manager", { concurrency: 4 }, () => {
  it("while it clones: the next one starts the clone again", async () => {
    const context = await setUp("kill_clone");
    const id = await addWorkspace(context.db);
    const first = await startManager("kill_clone", "hanging");
    await waitFor("the clone to run", async () => (await contents(context, id)).includes("container") && shell(context, id, "ls -a /workspace | grep unfinished").catch(() => null));
    await kill(first);
    assert.equal((await read(context.db, id)).status, "creating");
    assert.deepEqual(await contents(context, id), ["container", "network", "volume"], "the kill leaves everything behind");
    const before = await containerId(context, id);

    const second = await startManager("kill_clone");
    await waitForStatus(context.db, id, "running");
    await settle(context);
    assert.notEqual(await containerId(context, id), before);
    assert.equal(await shell(context, id, "cd repo && git status --porcelain && ls -a /workspace | grep -c unfinished || true"), "0");
    assert.match(await shell(context, id, "cat repo/index.html"), /html/);
    await kill(second);
    await tearDown(context);
  });

  it("while a workspace runs: nobody is interrupted", async () => {
    const context = await setUp("kill_running");
    const id = await addWorkspace(context.db);
    const first = await startManager("kill_running");
    await waitForStatus(context.db, id, "running");
    await shell(context, id, "echo draft > repo/draft.txt; echo temporary > /tmp/x");
    const before = await containerId(context, id);
    await kill(first);

    const second = await startManager("kill_running");
    await settle(context);
    assert.equal((await read(context.db, id)).status, "running");
    assert.equal(await containerId(context, id), before);
    assert.equal(await shell(context, id, "cat repo/draft.txt /tmp/x"), "draft\ntemporary");
    await kill(second);
    await tearDown(context);
  });

  // Which command gets interrupted depends on the moment, so this tries several. Each kill interrupts all four actions.
  let leftBehind = 0;
  const delays = [20, 150, 400, 900];
  for (const delay of delays) {
    it(`${delay} ms after requests to create, stop, wake and delete: leaves no orphans`, async () => {
      const name = `kill_${delay}`;
      const context = await setUp(name);
      const { db } = context;
      const change = async (manager: ChildProcess, id: string, to: "sleeping" | "waking" | "deleted") => {
        assert.ok(await transition(db, id, to));
        manager.send(id);
      };
      const first = await startManager(name);
      const [stopped, woken, deleted] = (await Promise.all([1, 2, 3].map(() => addWorkspace(db)))) as [string, string, string];
      for (const id of [stopped, woken, deleted]) first.send(id);
      await Promise.all(
        [stopped, woken, deleted].map(async (id) => {
          await waitForStatus(db, id, "running");
          await shell(context, id, "echo kept > repo/kept.txt");
        }),
      );
      await change(first, woken, "sleeping");
      await waitFor("the container to go", async () => (await contents(context, woken)).join() === "volume");

      const created = await addWorkspace(db);
      first.send(created);
      await Promise.all([change(first, stopped, "sleeping"), change(first, woken, "waking"), change(first, deleted, "deleted")]);
      await sleep(delay);
      await kill(first);
      const left = await differences(context);
      leftBehind += left.length;

      const second = await startManager(name); // Right away, so that commands from before may still be running
      await settle(context);
      const states = await Promise.all([created, stopped, woken, deleted].map(async (id) => (await read(db, id)).status));
      assert.deepEqual(states, ["running", "sleeping", "running", "deleted"]);
      await change(second, stopped, "waking");
      await waitForStatus(db, stopped, "running");
      for (const id of [stopped, woken]) assert.equal(await shell(context, id, "cat repo/kept.txt"), "kept");
      assert.equal(await shell(context, created, "cd repo && git status --porcelain && ls index.html"), "index.html");
      await kill(second);
      await tearDown(context);
    });
  }
  after(() => {
    console.log(`The ${delays.length} kills left ${leftBehind} differences, which the next manager put right`);
    assert.ok(leftBehind >= 10, "otherwise this did not test much");
  });
});

it("changes nothing while Docker does not answer", async () => {
  const context = await setUp("kill_without_docker");
  const { db } = context;
  const ids = [await addWorkspace(db), await addWorkspace(db, "html", { status: "running", clonedAt: new Date() })];
  const manager = await startManager("kill_without_docker", "normal", { ...process.env, DOCKER_HOST: "tcp://127.0.0.1:1" });
  await waitFor("the manager to give up", async () => manager.exitCode !== null);
  assert.notEqual(manager.exitCode, 0);
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await read(db, id)).status)), ["creating", "running"]);
  await tearDown(context);
});
