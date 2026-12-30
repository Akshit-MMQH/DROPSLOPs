// Starts everything: containers, migrations, storage bucket, then all apps.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { allKeys, loadEnv } from "@dropslop/config";
import { createDb, runMigrations } from "@dropslop/db";
import { createStorage, ensureBucket } from "@dropslop/services";
import { checkApps } from "./health.ts";

const STARTUP_TIMEOUT_MS = 90_000;
const appNames = ["web", "api", "worker", "sites"];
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

/** Only fills in a missing key. Replacing one would make every saved variable unreadable. */
function ensureEncryptionKey() {
  const env = readFileSync(".env", "utf8");
  if (process.env.ENCRYPTION_KEY || /^ENCRYPTION_KEY=./m.test(env)) return;
  const line = `ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`;
  const updated = /^ENCRYPTION_KEY=/m.test(env)
    ? env.replace(/^ENCRYPTION_KEY=/m, () => line)
    : `${env.replace(/\n*$/, "\n")}\n# Encrypts saved environment variables. Without it, they cannot be read.\n${line}\n`;
  writeFileSync(".env", updated);
  console.log("Added a new ENCRYPTION_KEY to .env. Keep it: saved variables cannot be read without it.");
}

function fail(message: string): never {
  console.error(`\n${message}`);
  stopApps();
  process.exit(1);
}

async function main() {
  process.chdir(fileURLToPath(new URL("..", import.meta.url)));

  if (!existsSync(".env")) {
    copyFileSync(".env.example", ".env");
    console.log("Created .env from .env.example");
  }
  ensureEncryptionKey();
  const env = loadEnv(allKeys);

  if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) {
    fail("Docker is not running. Start Docker Desktop and try again.");
  }
  const compose = spawnSync("docker", ["compose", "up", "--detach", "--wait"], { stdio: "inherit" });
  if (compose.status !== 0) fail("The containers did not become healthy. See `docker compose logs`.");

  const db = createDb(env.DATABASE_URL);
  await runMigrations(db);
  await db.$client.end();
  const storage = createStorage(env);
  await ensureBucket(storage, env.S3_BUCKET);
  storage.destroy();
  console.log("Database migrated, storage bucket ready");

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

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (!(await checkApps({ quiet: true }))) {
    if (Date.now() > deadline) {
      await checkApps();
      fail("Not every health check passed in time.");
    }
    await sleep(1000);
  }
  console.log("\nEverything is running. Press Ctrl+C to stop the apps.");
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
