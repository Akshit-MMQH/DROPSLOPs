import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const port = z.coerce.number().int().min(1).max(65535);
/** 32 random bytes. `pnpm dev` creates one. */
const encryptionKey = z
  .string({ error: "is missing. `pnpm dev` creates one" })
  .refine((value) => /^[A-Za-z0-9+/]{43}=$/.test(value), "must be 32 bytes in base64. `pnpm dev` creates one");
const positiveInt = z.coerce.number().int().positive();

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  WEB_PORT: port,
  API_PORT: port,
  WORKER_PORT: port,
  SITES_PORT: port.default(4002),
  API_URL: z.url({ protocol: /^https?$/ }),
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
});

export type Env = z.infer<typeof schema>;

export const allKeys = Object.keys(schema.shape) as (keyof Env)[];

const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));

/**
 * Loads the root .env if there is one (real environment variables win) and validates
 * only the variables the caller needs. Throws one error listing every problem.
 */
export function loadEnv<K extends keyof Env>(keys: readonly K[]): Pick<Env, K> {
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const mask = Object.fromEntries(keys.map((key) => [key, true]));
  const result = schema.pick(mask as Record<keyof Env, true>).safeParse(process.env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment variables:\n${problems.join("\n")}\nSee .env.example.`);
  }
  return result.data as Pick<Env, K>;
}
