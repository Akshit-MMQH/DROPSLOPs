import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { z } from "zod";

const port = z.coerce.number().int().min(1).max(65535);
/** 32 random bytes. `pnpm dev` creates one. */
const encryptionKey = z
  .string({ error: "is missing. `pnpm dev` creates one" })
  .refine((value) => /^[A-Za-z0-9+/]{43}=$/.test(value), "must be 32 bytes in base64. `pnpm dev` creates one");
const relayToken = z
  .string({ error: "is missing. `pnpm dev` creates one" })
  .regex(/^[0-9a-f]{64}$/, "must be 32 bytes in hexadecimal. `pnpm dev` creates one");
const positiveInt = z.coerce.number().int().positive();
const address = z
  .url({ protocol: /^https?$/ })
  .refine((value) => /^https?:\/\/[^/?#@]+\/?$/.test(value), "must not have a path");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  WEB_PORT: port,
  API_PORT: port,
  WORKER_PORT: port,
  SITES_PORT: port.default(4002),
  WORKSPACE_MANAGER_PORT: port.default(4003),
  WORKSPACE_GATEWAY_PORT: port.default(4004),
  WORKSPACE_RELAY_PORT: port.default(4005),
  API_URL: z.url({ protocol: /^https?$/ }),
  DASHBOARD_URL: address.optional(),
  SITES_URL: address.optional(),
  GITHUB_CLIENT_ID: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
  GITHUB_CLIENT_SECRET: z.string().min(20).optional(),
  ALLOWED_GITHUB_USERS: z
    .string()
    .transform((list) => list.split(/[\s,]+/).filter(Boolean).map((entry) => entry.toLowerCase()))
    .refine((list) => list.every((entry) => /^(id:\d+|[a-z0-9](-?[a-z0-9]){0,38})$/.test(entry)), "must be GitHub user names, or id:<number>")
    .optional(),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY: z.string().min(3),
  S3_SECRET_KEY: z.string().min(8),
  ENCRYPTION_KEY: encryptionKey,
  BUILD_TIMEOUT_SECONDS: positiveInt.default(600),
  BUILD_CPUS: z.coerce.number().positive().default(2),
  BUILD_MEMORY_MB: positiveInt.default(3072),
  BUILD_DISK_MB: positiveInt.default(1536),
  MAX_OUTPUT_MB: positiveInt.default(100),
  MAX_CACHE_MB: positiveInt.default(500),
  /** Another Docker runtime for builds and workspaces, such as gVisor's "runsc". */
  BUILD_RUNTIME: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
  WORKSPACE_CPUS: z.coerce.number().positive().default(2),
  WORKSPACE_MEMORY_MB: positiveInt.default(2048),
  WORKSPACE_DISK_MB: positiveInt.default(5000),
  WORKSPACE_MAX_HOURS: z.coerce.number().positive().default(12),
  /** 32 random bytes. Only the gateway and the relay in front of the workspaces know it. */
  WORKSPACE_RELAY_TOKEN: relayToken,
  MAX_AWAKE_WORKSPACES: positiveInt.default(2),
  MAX_WORKSPACES: positiveInt.default(3),
  MAX_ACTIVE_BUILDS: positiveInt.default(3),
  MAX_BUILDS_PER_DAY: positiveInt.default(50),
  MAX_BUILD_MINUTES_PER_DAY: positiveInt.default(120),
  MAX_PROJECTS: positiveInt.default(20),
  MAX_STORAGE_MB: positiveInt.default(2000),
  KEEP_DEPLOYMENTS: positiveInt.default(10),
  KEEP_DAYS: positiveInt.default(30),
  BACKUP_DIR: z.string().default("backups"),
  KEEP_BACKUPS: positiveInt.default(7),
  TUNNEL_ID: z.uuid().optional(),
});

export type Env = z.infer<typeof schema>;

export * from "./launch.ts";

export const allKeys = Object.keys(schema.shape) as (keyof Env)[];

const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));

/**
 * Reads the root .env if there is one (real environment variables win) and validates only the
 * variables the caller needs. Throws one error listing every problem. Nothing is added to
 * process.env, so an app and the programs it starts do not get secrets that they have no use for.
 */
export function loadEnv<K extends keyof Env>(
  keys: readonly K[],
  source: NodeJS.Dict<string> = { ...(existsSync(envFile) && parseEnv(readFileSync(envFile, "utf8"))), ...process.env },
): Pick<Env, K> {
  // An empty value in .env means that the setting is not used.
  const values = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  const mask = Object.fromEntries(keys.map((key) => [key, true]));
  const result = schema.pick(mask as Record<keyof Env, true>).safeParse(values);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment variables:\n${problems.join("\n")}\nSee .env.example.`);
  }
  return result.data as Pick<Env, K>;
}
