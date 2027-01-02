// Runs DROPSLOP for real use: builds the dashboard, starts every app, restarts any that stops, and
// makes a backup every day.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { resolveAddresses } from "@dropslop/config";
import { lastBackup } from "./backup.ts";
import { waitForApps } from "./health.ts";
import { prepareStack, root } from "./stack.ts";

const STARTUP_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const running = new Map<string, ChildProcess>();
let stopping = false;

const web = join(root, "apps/web");
const next = createRequire(join(web, "package.json")).resolve("next/dist/bin/next");
const environment = { ...process.env, NODE_ENV: "production" };

function keepRunning(name: string, args: string[], cwd: string, failures = 0) {
  if (stopping) return;
  const started = Date.now();
  const child = spawn(process.execPath, args, { cwd, stdio: "inherit", env: environment });
  running.set(name, child);
  child.once("exit", (code, signal) => {
    running.delete(name);
    if (stopping) return;
    // Waits longer each time, but starts over once it has run for a while.
    const count = Date.now() - started > 60_000 ? 1 : failures + 1;
    const seconds = Math.min(60, 2 ** count);
    console.error(`${name} stopped (${signal ?? `exit code ${code}`}). Starting it again in ${seconds} seconds.`);
    setTimeout(() => keepRunning(name, args, cwd, count), seconds * 1000);
  });
}

async function stop() {
  if (stopping) return;
  stopping = true;
  console.log("Stopping. A build that is running is cancelled.");
  for (const child of running.values()) child.kill("SIGTERM");
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (running.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  for (const child of running.values()) child.kill("SIGKILL");
  process.exit(0);
}

async function main() {
  const env = await prepareStack();
  const build = spawnSync(process.execPath, [next, "build"], { cwd: web, stdio: "inherit", env: environment });
  if (build.status !== 0) throw new Error("The dashboard could not be built.");

  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop());
  keepRunning("web", [next, "start", "-H", "127.0.0.1", "-p", String(env.WEB_PORT)], web);
  for (const name of ["api", "worker", "sites", "workspace-manager", "workspace-gateway"]) {
    keepRunning(name, ["src/index.ts"], join(root, "apps", name));
  }
  if (!(await waitForApps(STARTUP_TIMEOUT_MS))) {
    console.error("Not every health check passed. The apps keep running; see the messages above.");
  }

  const backUpDaily = () => {
    if (stopping || running.has("backup") || Date.now() - lastBackup(env.BACKUP_DIR) < DAY_MS) return;
    const child = spawn(process.execPath, ["scripts/backup.ts"], { cwd: root, stdio: "inherit" });
    running.set("backup", child);
    child.once("exit", (code) => {
      running.delete("backup");
      if (code !== 0 && !stopping) console.error("THE DAILY BACKUP FAILED. It is tried again in an hour.");
    });
  };
  backUpDaily();
  setInterval(backUpDaily, 60 * 60 * 1000);

  const { dashboard, isPublic } = resolveAddresses(env);
  console.log(`\nRunning at ${dashboard.origin}${isPublic ? ", once `pnpm tunnel` is running too" : ""}. Press Ctrl+C to stop.`);
}

main().catch((error: unknown) => {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
  void (running.size > 0 && stop());
});
