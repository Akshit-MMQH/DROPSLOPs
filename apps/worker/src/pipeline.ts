import { type CacheReport, type Db, deployments, type DeploymentStage, projects, type StageTimings } from "@dropslop/db";
import { BuildLog, parseGitHubUrl, publishEnd, saveUnsavedLines, type Vault } from "@dropslop/services";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { BuildContainer, type Limits, removeLeftoverContainers } from "./container.ts";
import { DependencyCache, identify, messageOf, reportHit } from "./dependency-cache.ts";
import { type BuildPlan, detectPlan, findOutput } from "./detect.ts";
import { BuildError } from "./errors.ts";
import { readOutput } from "./output.ts";
import { checkSite } from "./site-check.ts";
import { deleteUpload, type Storage, uploadFile } from "./storage.ts";
import { LeakDetector, loadVariables, type Variables } from "./variables.ts";

export interface PipelineContext {
  db: Db;
  redis: Redis;
  storage: Storage;
  limits: Limits;
  /** Decrypts the environment variables of projects. */
  vault: Vault;
  /** The local port of the site server, which has to serve a site before it can go live. */
  sitesPort: number;
  /** The domain that all sites are under. */
  sitesDomain: string;
  /** Labels this worker's containers, so that it can find them again after a crash. */
  workerId: string;
  /** Values to remove from build logs. */
  secrets?: string[];
  /** Aborted when the worker shuts down. */
  shutdown?: AbortSignal;
  /** Replaced in tests, which build from local repositories. */
  cloneUrl?: (repoUrl: string) => string;
}

const REPO = "/workspace/repo";

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function githubCloneUrl(repoUrl: string): string {
  // Checked again here because the worker should not trust what it reads from the database.
  const repo = parseGitHubUrl(repoUrl);
  if (!repo) throw new BuildError("The repository URL is not a GitHub HTTPS URL");
  return `${repo.url}.git`;
}

/** Builds one queued deployment. Does nothing if it was already picked up. */
export async function runDeployment(context: PipelineContext, deploymentId: string): Promise<void> {
  const { db, redis, storage, limits, secrets } = context;

  const [deployment] = await db
    .update(deployments)
    .set({ status: "building" })
    .where(and(eq(deployments.id, deploymentId), eq(deployments.status, "queued")))
    .returning();
  if (!deployment) return;

  let variables: Variables = {};
  let variablesError: unknown;
  try {
    variables = await loadVariables(db, context.vault, deployment.projectId);
  } catch (error) {
    variablesError = error; // Reported below, once there is a log to report it in
  }
  const log = new BuildLog({
    db,
    redis,
    deploymentId,
    secrets: [...(secrets ?? []), ...Object.values(variables)],
  });
  const timeout = AbortSignal.timeout(limits.timeoutSeconds * 1000);
  const signal = context.shutdown ? AbortSignal.any([timeout, context.shutdown]) : timeout;
  const timings: StageTimings = {};
  let cache: CacheReport | null = null;
  let container: BuildContainer | undefined;
  let result: Partial<typeof deployments.$inferInsert> = { status: "ready", errorReason: null };

  async function stage<T>(name: DeploymentStage, run: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    log.stage = name;
    const timing: { startedAt: string; finishedAt?: string } = { startedAt: new Date().toISOString() };
    timings[name] = timing;
    const status = name === "upload" || name === "activate" ? "deploying" : "building";
    await db.update(deployments).set({ status, stageTimings: timings, cache }).where(eq(deployments.id, deploymentId));
    try {
      return await run();
    } finally {
      timing.finishedAt = new Date().toISOString();
    }
  }

  async function run(box: BuildContainer, command: string[], cwd: string, failure: string, variables?: Variables) {
    const code = await box.exec(command, { cwd, signal, variables, onOutput: log.write });
    log.endCommand();
    if (code === 0) return;
    signal.throwIfAborted();
    const limit = await box.limitReached(limits);
    throw new BuildError(limit ? `${failure}: ${limit}` : `${failure} (exit code ${code})`);
  }

  /** Installs from the cache if there is one. If there is none, fills it for the next deployment. */
  async function install(box: BuildContainer, plan: BuildPlan, projectId: string) {
    const identity = await identify(box, plan, REPO, signal);
    const store = identity && new DependencyCache({ db, storage, projectId, identity, maxMb: limits.cacheMb });
    cache = { status: store ? "miss" : "off" };

    let started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const restored = await store?.restore(box, signal);
    const restoreMs = elapsed();
    if (restored) log.system(`Cache hit: restored ${megabytes(restored.bytes)} of packages in ${restoreMs} ms`);
    else if (store) log.system("Cache miss: no packages saved for this lockfile, Node version and package manager");
    else log.system("Cache off: the repository has no lockfile");

    log.system(`Installing with ${plan.packageManager}: ${plan.install.join(" ")}`);
    started = performance.now();
    try {
      await run(box, plan.install, REPO, "Installing dependencies failed", variables);
    } catch (error) {
      // This lockfile installed before, so the cache may be to blame. The next try goes without it.
      if (restored && !signal.aborted) await store?.discard().catch((e) => console.error("cache:", messageOf(e)));
      throw error;
    }
    const installMs = elapsed();
    if (restored) {
      const report = reportHit({ ...restored, restoreMs, installMs });
      cache = report;
      if (report.status === "hit" && report.savedMs > 0) {
        log.system(`The cache saved ${(report.savedMs / 1000).toFixed(1)} seconds`);
      }
      return;
    }
    if (!store || !plan.packageManager) return;

    started = performance.now();
    try {
      const bytes = await store.save(box, plan.packageManager, installMs, signal);
      const saveMs = elapsed();
      cache = { status: "miss", installMs, saveMs, ...(bytes !== null && { bytes }) };
      log.system(
        bytes === null
          ? "The packages were not cached, because there are none or they are too large"
          : `Cached ${megabytes(bytes)} of packages in ${saveMs} ms`,
      );
    } catch (error) {
      signal.throwIfAborted();
      // Costs time later, but this deployment is fine.
      console.error("could not save the dependency cache:", messageOf(error));
      log.system("The packages could not be cached");
    }
  }

  try {
    if (variablesError) {
      console.error(`variables of ${deployment.projectId}:`, messageOf(variablesError));
      throw new BuildError("The environment variables could not be decrypted. Enter them again.");
    }
    const [project] = await db.select().from(projects).where(eq(projects.id, deployment.projectId));
    if (!project) throw new Error("The project is missing");
    const url = (context.cloneUrl ?? githubCloneUrl)(project.repoUrl);
    const sha = deployment.commitSha;

    const box = await stage("clone", async () => {
      log.system("Starting a build container");
      const box = await BuildContainer.start({ deploymentId, workerId: context.workerId, limits, signal });
      container = box;
      log.system(`Cloning ${project.repoUrl} at ${sha}`);
      const failure = `Could not fetch commit ${sha.slice(0, 7)} from the repository`;
      await run(box, ["mkdir", "-p", "/workspace/home", REPO], "/workspace", failure);
      await run(box, ["git", "init", "--quiet"], REPO, failure);
      await run(box, ["git", "fetch", "--quiet", "--depth=1", "--no-tags", url, sha], REPO, failure);
      await run(box, ["git", "-c", "advice.detachedHead=false", "checkout", "--quiet", sha], REPO, failure);
      return box;
    });

    const plan = await detectPlan(box, REPO, signal);
    if (plan.packageManager) {
      await stage("install", () => install(box, plan, project.id));
      await stage("build", async () => {
        log.system(`Building: ${plan.build.join(" ")}`);
        await run(box, ["touch", "/workspace/build-started"], REPO, "The build failed");
        await run(box, plan.build, REPO, "The build failed", variables);
      });
    }

    await stage("upload", async () => {
      const folder = await findOutput(box, REPO, { built: plan.packageManager !== null, signal });
      log.system(`Uploading ${folder === "." ? "the repository root" : folder}`);
      const { output, exit } = box.stream(
        ["tar", "--create", "--hard-dereference", "--exclude=./.git", "--exclude=./node_modules", "--file=-", "."],
        { cwd: `${REPO}/${folder}`, signal },
      );
      // Handled below. This stops an abort from surfacing as an unhandled rejection first.
      exit.catch(() => {});
      const leaks = new LeakDetector(variables);
      const { count, bytes } = await readOutput(output, limits.outputMb * 1024 * 1024, (path, content) => {
        leaks.check(path, content);
        return uploadFile(storage, deploymentId, path, content, signal);
      });
      if ((await exit) !== 0) throw new Error("tar failed while reading the output");
      result.outputBytes = bytes;
      log.system(`Uploaded ${count} files (${(bytes / 1024).toFixed(1)} KB)`);
      for (const warning of leaks.warnings()) log.system(warning);
    });

    await stage("activate", async () => {
      log.system("Checking that the site responds");
      await checkSite(context.sitesPort, context.sitesDomain, deploymentId, signal);
      if (deployment.branch !== project.productionBranch) {
        log.system(`Ready. Only ${project.productionBranch} replaces the live site`);
        return;
      }
      // Last, so that the current site stays up if anything before this fails.
      const switched = await activate(db, project.id, deploymentId);
      log.system(switched ? "Live" : "Ready. A newer deployment is already live");
    });
  } catch (error) {
    let errorReason: string;
    if (context.shutdown?.aborted) errorReason = "The build worker was stopped during the build";
    else if (timeout.aborted) {
      errorReason = `The build took longer than the ${limits.timeoutSeconds} second limit (during ${log.stage})`;
    } else if (error instanceof BuildError) errorReason = error.message;
    else {
      console.error(`deployment ${deploymentId}:`, error);
      errorReason = "Something went wrong on our side. Try again.";
    }
    log.system(errorReason);
    result = { status: "failed", errorReason, outputBytes: null };
  }

  // Each step runs even if another fails. What is missed is cleaned up when the worker restarts.
  const cleanup = await Promise.allSettled([
    container?.remove(),
    log.close(),
    result.status === "failed" ? deleteUpload(storage, deploymentId) : undefined,
  ]);
  for (const step of cleanup) {
    if (step.status === "rejected") console.error(`cleanup of ${deploymentId}:`, step.reason);
  }
  await db
    .update(deployments)
    .set({ ...result, stageTimings: timings, cache, finishedAt: new Date() })
    .where(eq(deployments.id, deploymentId));
  await announceEnd(redis, deploymentId);
}

/** Points the project's address at this deployment, unless a newer one is already live. */
async function activate(db: Db, projectId: string, deploymentId: string): Promise<boolean> {
  const createdAt = (id: unknown) => sql`(select created_at from deployments where id = ${id})`;
  const updated = await db
    .update(projects)
    .set({ activeDeploymentId: deploymentId })
    .where(
      and(
        eq(projects.id, projectId),
        sql`coalesce(${createdAt(projects.activeDeploymentId)} < ${createdAt(deploymentId)}, true)`,
      ),
    )
    .returning({ id: projects.id });
  return updated.length > 0;
}

/**
 * Cleans up after a worker that crashed: removes its containers and partial uploads, and marks
 * its builds as failed. Must run before this worker takes any job. Assumes one worker per database.
 */
export async function recover({ db, redis, storage, workerId }: PipelineContext): Promise<void> {
  await removeLeftoverContainers(workerId);
  const interrupted = await db
    .select({ id: deployments.id, activeId: projects.activeDeploymentId })
    .from(deployments)
    .innerJoin(projects, eq(projects.id, deployments.projectId))
    .where(inArray(deployments.status, ["building", "deploying"]));
  for (const { id, activeId } of interrupted) {
    if (id === activeId) {
      // It went live just before the crash, so only the bookkeeping is missing.
      await saveUnsavedLines(db, redis, id);
      await db
        .update(deployments)
        .set({ status: "ready", finishedAt: new Date() })
        .where(eq(deployments.id, id));
      await announceEnd(redis, id);
      continue;
    }
    await deleteUpload(storage, id);
    await saveUnsavedLines(db, redis, id);
    await db
      .update(deployments)
      .set({
        status: "failed",
        errorReason: "The build worker stopped unexpectedly during the build",
        finishedAt: new Date(),
      })
      .where(eq(deployments.id, id));
    await announceEnd(redis, id);
  }
}

/** Only makes readers notice sooner. They also check the status every few seconds. */
async function announceEnd(redis: Redis, deploymentId: string) {
  if (redis.status !== "ready") return;
  await publishEnd(redis, deploymentId).catch((error) => console.error("redis:", error.message));
}
