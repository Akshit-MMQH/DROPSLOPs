// Starts everything for development: containers, migrations, storage bucket, then all apps with reloading.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { waitForApps } from "./health.ts";
import { prepareStack } from "./stack.ts";

const STARTUP_TIMEOUT_MS = 90_000;
const appNames = ["web", "api", "worker", "sites", "workspace-manager", "workspace-gateway"];
const apps: ChildProcess[] = [];

function stopApps() {
  for (const { pid, exitCode } of apps) {
    if (!pid || exitCode !== null) continue;
    // Kill the whole tree, because each app runs under a shell, pnpm and a file watcher.
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(-pid, "SIGTERM");
    }
  }
}

function fail(message: string): never {
  console.error(`\n${message}`);
  stopApps();
  process.exit(1);
}

async function main() {
  const env = await prepareStack();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stopApps();
      process.exit(0);
    });
  }
  for (const name of appNames) {
    // A single command string, because pnpm is a .cmd shim on Windows and needs a shell.
    const app = spawn(`pnpm --filter @dropslop/${name} dev`, {
      shell: true,
      stdio: "inherit",
      detached: process.platform !== "win32",
      env: { ...process.env, PORT: String(env.WEB_PORT) }, // PORT is only read by Next
    });
    app.once("exit", (code) => fail(`The ${name} app stopped (exit code ${code}).`));
    apps.push(app);
  }
  if (!(await waitForApps(STARTUP_TIMEOUT_MS))) fail("Not every health check passed in time.");
  console.log(`\nEverything is running. Open http://127.0.0.1:${env.WEB_PORT}. Press Ctrl+C to stop the apps.`);
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
