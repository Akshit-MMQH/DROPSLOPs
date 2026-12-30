// What `pnpm dev`, `pnpm start` and `pnpm restore` have in common: settings, containers, database, storage.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { allKeys, checkLaunch, type Env, loadEnv } from "@dropslop/config";
import { createDb, runMigrations } from "@dropslop/db";
import { createStorage, ensureBucket } from "@dropslop/services";

export const root = fileURLToPath(new URL("..", import.meta.url));
/** The first one that can cut build containers off from this machine. */
const MIN_DOCKER = 28;

const KEY_LINE = /^ENCRYPTION_KEY=.*$/m;
const newKeyLine = () => `ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`;

/** Fills in .env.example with a random password for each service, and a random key. */
export function createSettings(example: string): string {
  const passwords = new Map<string, string>();
  return example
    .replace(/change-me-[a-z]+/g, (placeholder) => {
      if (!passwords.has(placeholder)) passwords.set(placeholder, randomBytes(24).toString("hex"));
      return passwords.get(placeholder)!;
    })
    .replace(KEY_LINE, newKeyLine);
}

function ensureSettings() {
  if (!existsSync(".env")) {
    writeFileSync(".env", createSettings(readFileSync(".env.example", "utf8")), { mode: 0o600 });
    console.log("Created .env with random passwords and a new ENCRYPTION_KEY. Keep a copy of it somewhere safe.");
    return;
  }
  // Only fills in a missing key. Replacing one would make every saved variable unreadable.
  const env = readFileSync(".env", "utf8");
  if (process.env.ENCRYPTION_KEY || /^ENCRYPTION_KEY=./m.test(env)) return;
  const updated = KEY_LINE.test(env)
    ? env.replace(KEY_LINE, newKeyLine)
    : `${env.replace(/\n*$/, "\n")}\n# Encrypts saved environment variables. Without it, they cannot be read.\n${newKeyLine()}\n`;
  writeFileSync(".env", updated);
  console.log("Added a new ENCRYPTION_KEY to .env. Keep it: saved variables cannot be read without it.");
}

function checkDocker() {
  let version: string;
  try {
    version = execFileSync("docker", ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    throw new Error("Docker is not running, or you may not use it. Start it and try again.");
  }
  if (Number.parseInt(version, 10) < MIN_DOCKER) {
    throw new Error(`Docker ${version.trim()} is too old to isolate builds. Version ${MIN_DOCKER} or newer is needed.`);
  }
}

/** Starts the containers and brings the database and storage up to date. */
export async function prepareStack(): Promise<Env> {
  process.chdir(root);
  ensureSettings();
  const env = loadEnv(allKeys);
  checkLaunch(env);
  checkDocker();
  const compose = spawnSync("docker", ["compose", "up", "--detach", "--wait"], { stdio: "inherit" });
  if (compose.status !== 0) throw new Error("The containers did not become healthy. See `docker compose logs`.");

  const db = createDb(env.DATABASE_URL);
  try {
    await runMigrations(db);
  } catch (error) {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    if ((cause as { code?: string }).code === "28P01") {
      throw new Error(
        "Postgres does not accept the password in .env. Its data was created with another one. Restore the old .env, or see README.md, \"Changing passwords\".",
      );
    }
    throw cause;
  } finally {
    await db.$client.end();
  }
  const storage = createStorage(env);
  await ensureBucket(storage, env.S3_BUCKET);
  storage.destroy();
  console.log("Database migrated, storage bucket ready");
  return env;
}
