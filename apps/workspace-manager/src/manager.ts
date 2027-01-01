import { setTimeout as sleep } from "node:timers/promises";
import { type Container, docker } from "@dropslop/containers";
import { type Db, type WorkspaceStatus, workspaces } from "@dropslop/db";
import { AWAKE, parseGitHubUrl, transition, type Workspace } from "@dropslop/services";
import { eq, inArray, or } from "drizzle-orm";
import { Box, listBoxes, type WorkspaceLimits } from "./box.ts";

const REPO = "/workspace/repo";
/** Renamed to the one above when the clone is complete, so an interrupted clone is never mistaken for a finished one. */
const UNFINISHED = "/workspace/.unfinished-clone";

const MAX_FILES = 1_000_000;
/** Below this, no workspace stays awake. Otherwise they could take down the database, which is on the same disk. */
const RESERVE_MB = 5000;

export interface ManagerContext {
  db: Db;
  limits: WorkspaceLimits;
  /** Labels what belongs to this manager, so that it finds it again after a crash. */
  managerId: string;
  /** The name of the container that is the only way out of a workspace. */
  proxy: string;
  /** Replaced in tests. */
  cloneUrl?: (repoUrl: string) => string;
  times?: Partial<typeof TIMES>;
}

const TIMES = {
  /** Between two comparisons of the database with Docker, and two measurements of a volume */
  compareMs: 30_000,
  /** For starting a workspace, including the clone */
  startMs: 10 * 60_000,
  measureMs: 2 * 60_000,
};

/** The message is shown to the user. */
class WorkspaceError extends Error {}

interface Task {
  /** Something changed while it was running, so it has to look once more. */
  again: boolean;
  /** What it is acting on. Null until it has read it. */
  status: WorkspaceStatus | null;
  /** Aborted when the workspace got another state, so that deleting does not wait for a long clone. */
  stop: AbortController;
  done: Promise<void>;
}

/** With the cause, because an error of the database only repeats the query. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? [error.message, ...(error.cause ? [messageOf(error.cause)] : [])].join(": ") : String(error);

/**
 * Makes Docker match the database. Every step can be interrupted and repeated, because the manager
 * can be killed at any moment. There is at most one task for each workspace at a time.
 */
export class WorkspaceManager {
  private readonly context: ManagerContext;
  private readonly times: typeof TIMES;
  private readonly tasks = new Map<string, Task>();
  private readonly shutdown = new AbortController();
  /** How much each workspace may use now. More than the limit if it already did when it was woken. */
  private readonly allowed = new Map<string, { mb: number; files: number }>();
  private readonly reported = new Set<string>();

  constructor(context: ManagerContext) {
    this.context = context;
    this.times = { ...TIMES, ...context.times };
  }

  /** Compares everything right away, and then regularly until `stop` is called. */
  async start(): Promise<void> {
    await this.compare({ startup: true });
    void (async () => {
      while (!this.shutdown.signal.aborted) {
        await sleep(this.times.compareMs, undefined, { signal: this.shutdown.signal });
        // If Docker or the database does not answer, nothing is known, so nothing is changed.
        await this.compare().catch((error) => console.error("comparing workspaces:", messageOf(error)));
      }
    })().catch(() => {}); // Stopped while it was waiting
  }

  /** Leaves running workspaces alone. What is not done yet continues after the next start. */
  async stop(): Promise<void> {
    this.shutdown.abort();
    await this.idle();
  }

  /** Waits until nothing is being done. */
  async idle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.all([...this.tasks.values()].map(({ done }) => done));
  }

  /**
   * Finds every difference between the database and Docker, and starts to remove it. Once at startup
   * is not enough: Docker may still create a container that was asked for before a crash.
   */
  async compare({ startup = false } = {}): Promise<void> {
    const { db, managerId } = this.context;
    const { containers, networks, volumes } = await listBoxes(managerId);
    const found = [...new Set([...containers, ...networks, ...volumes])];
    const rows = await db
      .select({ id: workspaces.id, status: workspaces.status })
      .from(workspaces)
      .where(or(inArray(workspaces.status, [...AWAKE]), inArray(workspaces.id, found)));

    const known = new Map(rows.map(({ id, status }) => [id, status]));
    for (const id of new Set([...known.keys(), ...found])) {
      const status = known.get(id);
      const isAwake = AWAKE.some((awake) => awake === status);
      if (isAwake || status === "deleted" || containers.has(id) || networks.has(id)) this.look(id, startup);
      if (!status && volumes.has(id) && !this.reported.has(id)) {
        this.reported.add(id);
        console.warn(`The volume ${new Box(id, managerId).name} belongs to no workspace in the database. It is kept, because it may hold someone's work.`);
      }
    }
  }

  /** Call this when someone has changed the state of a workspace. */
  async changed(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (task) {
      const [row] = await this.context.db.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, id));
      if (task.status && task.status !== row?.status) task.stop.abort();
    }
    this.look(id);
  }

  private look(id: string, startup = false): void {
    const current = this.tasks.get(id);
    if (current) {
      current.again = true;
      return;
    }
    if (this.shutdown.signal.aborted) return;
    const task: Task = { again: false, status: null, stop: new AbortController(), done: Promise.resolve() };
    this.tasks.set(id, task);
    task.done = this.work(id, task, startup);
  }

  private async work(id: string, task: Task, startup: boolean): Promise<void> {
    do {
      task.again = false;
      task.status = null;
      task.stop = new AbortController();
      try {
        await this.match(id, task, startup);
      } catch (error) {
        // The next comparison tries again.
        if (!task.stop.signal.aborted && !this.shutdown.signal.aborted) console.error(`workspace ${id}:`, messageOf(error));
      }
    } while (task.again && !this.shutdown.signal.aborted);
    this.tasks.delete(id);
  }

  /** Makes Docker match the state that the workspace has in the database right now. */
  private async match(id: string, task: Task, startup: boolean): Promise<void> {
    const { db, managerId } = this.context;
    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, id));
    const box = new Box(id, managerId);
    task.status = workspace?.status ?? null;
    if (workspace?.status === "creating" || workspace?.status === "waking") return this.bringUp(workspace, box, task);
    if (workspace?.status === "running") return this.check(id, box, task, startup);
    this.allowed.delete(id);
    // Only this state removes files. A workspace that is not in the database may be missing by mistake.
    await box.remove({ volume: workspace?.status === "deleted" });
  }

  private async bringUp(workspace: Workspace, box: Box, task: Task): Promise<void> {
    const { db } = this.context;
    const timeout = AbortSignal.timeout(this.times.startMs);
    const signal = AbortSignal.any([timeout, task.stop.signal, this.shutdown.signal]);
    try {
      await this.startContainer(workspace, box, signal);
    } catch (error) {
      if (task.stop.signal.aborted || this.shutdown.signal.aborted) throw error;
      let reason: string;
      if (error instanceof WorkspaceError) reason = error.message;
      else if (timeout.aborted) reason = `It took longer than ${Math.round(this.times.startMs / 60_000)} minutes to start`;
      else {
        // Without an answer from Docker, this throws too. The workspace then stays as it is until there is one.
        await docker(["version", "--format={{.Server.Version}}"]);
        console.error(`workspace ${workspace.id}:`, messageOf(error));
        reason = "Something went wrong on our side. Try again.";
      }
      await transition(db, workspace.id, "failed", { reason });
      task.again = true; // To remove what was started
      return;
    }
    const isRunning = await transition(db, workspace.id, "running", { clonedAt: workspace.clonedAt ?? new Date() });
    if (!isRunning) task.again = true; // Deleted in the meantime
  }

  private async startContainer(workspace: Workspace, box: Box, signal: AbortSignal): Promise<void> {
    const { limits, proxy } = this.context;
    await box.removeContainers(); // From an attempt that was interrupted
    if (!(await box.hasVolume())) {
      if (workspace.clonedAt) throw new WorkspaceError("Its files no longer exist. Delete it and create a new one.");
      await box.createVolume();
    }
    const disk = await box.measure(signal);
    if (disk.freeMb < RESERVE_MB) throw new WorkspaceError("This machine is almost out of disk space");
    // Whoever is over the limit must be able to wake the workspace, or they could never delete anything.
    this.allowed.set(workspace.id, { mb: Math.max(limits.diskMb, disk.usedMb), files: Math.max(MAX_FILES, disk.files) });

    await box.createNetwork();
    await box.connectProxy(proxy);
    signal.throwIfAborted();
    const container = await box.start(limits, disk, signal);
    if (!workspace.clonedAt) await this.clone(workspace, box, container, signal);
  }

  private async clone(workspace: Workspace, box: Box, container: Container, signal: AbortSignal): Promise<void> {
    const run = async (command: string[], signal: AbortSignal) => {
      const code = await container.exec(command, { signal });
      if (code !== 0) throw new WorkspaceError(`The repository could not be cloned (exit code ${code})`);
    };
    // Complete, but the manager was killed before it could save that.
    if ((await container.exec(["test", "-d", REPO], { signal })) === 0) return;
    await run(["rm", "-rf", UNFINISHED], signal);
    await run(["mkdir", "-p", "/workspace/home"], signal);
    const url = (this.context.cloneUrl ?? githubCloneUrl)(workspace.repoUrl);
    const command = ["git", "clone", "--quiet", "--single-branch", `--branch=${workspace.branch}`, "--", url, UNFINISHED];
    await this.withinLimit(workspace.id, box, signal, (signal) => run(command, signal));
    await run(["mv", "--no-target-directory", UNFINISHED, REPO], signal);
  }

  /** Stops what it runs as soon as the files take up too much space. */
  private async withinLimit(id: string, box: Box, signal: AbortSignal, run: (signal: AbortSignal) => Promise<void>) {
    const end = new AbortController();
    const both = AbortSignal.any([signal, end.signal]);
    let problem: unknown;
    const watch = (async () => {
      while (!both.aborted) {
        await sleep(this.times.compareMs, undefined, { signal: both });
        const message = await this.findDiskProblem(id, box, both);
        if (message) throw new WorkspaceError(message);
      }
    })().catch((error) => {
      if (both.aborted) return;
      problem = error;
      end.abort();
    });
    try {
      await run(both);
    } catch (error) {
      throw problem ?? error;
    } finally {
      end.abort();
      await watch;
    }
  }

  private async check(id: string, box: Box, task: Task, startup: boolean): Promise<void> {
    const { db, limits, proxy } = this.context;
    const state = await box.state();
    if (!state?.running) {
      if (state?.exitCode === 0) await transition(db, id, "sleeping", { reason: `It was awake for ${limits.maxHours} hours` });
      // Most likely the machine was restarted. The files are fine, and it can be woken again.
      else if (startup) await transition(db, id, "sleeping");
      else await transition(db, id, "failed", { reason: state?.outOfMemory ? "It ran out of memory" : "It stopped unexpectedly" });
      task.again = true;
      return;
    }
    const problem = await this.findDiskProblem(id, box, AbortSignal.any([task.stop.signal, this.shutdown.signal]));
    if (problem) {
      await transition(db, id, "sleeping", { reason: problem });
      task.again = true;
      return;
    }
    await box.connectProxy(proxy);
  }

  /** Returns what to tell the user if the workspace may not go on like this. */
  private async findDiskProblem(id: string, box: Box, signal: AbortSignal): Promise<string | null> {
    const { diskMb } = this.context.limits;
    const timeout = AbortSignal.timeout(this.times.measureMs);
    let disk: Awaited<ReturnType<Box["measure"]>>;
    try {
      disk = await box.measure(AbortSignal.any([signal, timeout]));
    } catch (error) {
      if (timeout.aborted && !signal.aborted) return "Its files could not be measured in time";
      throw error;
    }
    const allowed = this.allowed.get(id) ?? { mb: diskMb, files: MAX_FILES };
    if (disk.freeMb < RESERVE_MB) return "This machine is almost out of disk space";
    if (disk.usedMb > allowed.mb) return `Its files take up more than ${diskMb} MB. Wake it and delete some.`;
    if (disk.files > allowed.files) return `It has more than ${MAX_FILES} files. Wake it and delete some.`;
    // Space that was freed cannot be filled again.
    this.allowed.set(id, { mb: Math.max(diskMb, disk.usedMb), files: Math.max(MAX_FILES, disk.files) });
    return null;
  }
}

function githubCloneUrl(repoUrl: string): string {
  // Checked again here because the manager should not trust what it reads from the database.
  const repo = parseGitHubUrl(repoUrl);
  if (!repo) throw new WorkspaceError("The repository URL is not a GitHub HTTPS URL");
  return `${repo.url}.git`;
}
