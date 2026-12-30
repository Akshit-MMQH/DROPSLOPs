import type { BuildContainer } from "./container.ts";
import { BuildError } from "./errors.ts";

export interface BuildPlan {
  /** Null when there is nothing to install or build. */
  packageManager: "npm" | "pnpm" | "yarn" | null;
  /** For example "pnpm@10", or exactly what package.json declares. */
  packageManagerVersion: string;
  lockfile: string | null;
  install: string[];
  build: string[];
}

const STATIC_PLAN: BuildPlan = {
  packageManager: null,
  packageManagerVersion: "",
  lockfile: null,
  install: [],
  build: [],
};

/** Decides how to build a site from its top-level files. */
export function planBuild(files: {
  names: string[];
  packageJson: string | null;
  pnpmLock: string | null;
  yarnLock: string | null;
}): BuildPlan {
  if (files.packageJson === null) return STATIC_PLAN;

  let manifest: { scripts?: { build?: unknown }; packageManager?: unknown } | null;
  try {
    manifest = JSON.parse(files.packageJson.replace(/^\uFEFF/, ""));
  } catch {
    throw new BuildError("package.json is not valid JSON");
  }
  if (typeof manifest?.scripts?.build !== "string") return STATIC_PLAN;

  // Use what the cache has without asking the registry about it again. Does nothing without a cache.
  const offline = "--prefer-offline";
  const has = (name: string) => files.names.includes(name);
  const declared =
    typeof manifest.packageManager === "string" ? manifest.packageManager.split("@")[0] : undefined;

  const exactly = declared ? String(manifest.packageManager) : undefined;

  if (declared === "pnpm" || (!declared && has("pnpm-lock.yaml"))) {
    // Without a declared version, use one that can read the lockfile.
    const old = /^lockfileVersion: '?6/m.test(files.pnpmLock ?? "");
    const pnpm = ["corepack", declared ? "pnpm" : old ? "pnpm@8" : "pnpm@10"];
    const frozen = has("pnpm-lock.yaml") ? "--frozen-lockfile" : "--no-frozen-lockfile";
    return {
      packageManager: "pnpm",
      packageManagerVersion: exactly ?? pnpm[1]!,
      lockfile: has("pnpm-lock.yaml") ? "pnpm-lock.yaml" : null,
      install: [...pnpm, "install", frozen, offline],
      build: [...pnpm, "run", "build"],
    };
  }
  if (declared === "yarn" || (!declared && has("yarn.lock"))) {
    const modern =
      typeof manifest.packageManager === "string"
        ? !manifest.packageManager.startsWith("yarn@1.")
        : (files.yarnLock ?? "").includes("__metadata:");
    const yarn = ["corepack", declared ? "yarn" : modern ? "yarn@4" : "yarn@1"];
    const frozen = has("yarn.lock") ? [modern ? "--immutable" : "--frozen-lockfile"] : [];
    return {
      packageManager: "yarn",
      packageManagerVersion: exactly ?? yarn[1]!,
      lockfile: has("yarn.lock") ? "yarn.lock" : null,
      install: [...yarn, "install", ...frozen, ...(modern ? [] : [offline])],
      build: [...yarn, "run", "build"],
    };
  }
  if (declared && declared !== "npm") {
    throw new BuildError("Unsupported package manager. Use npm, pnpm or yarn.");
  }
  if (!declared && !has("package-lock.json") && (has("bun.lock") || has("bun.lockb"))) {
    throw new BuildError("Bun is not supported yet. Use npm, pnpm or yarn.");
  }
  // In the order npm looks for them.
  const lockfile = ["npm-shrinkwrap.json", "package-lock.json"].find(has) ?? null;
  return {
    packageManager: "npm",
    packageManagerVersion: "npm", // Comes with Node, so the Node version covers it
    lockfile,
    install: ["npm", lockfile ? "ci" : "install", offline],
    build: ["npm", "run", "build"],
  };
}

export async function detectPlan(
  container: BuildContainer,
  cwd: string,
  signal: AbortSignal,
): Promise<BuildPlan> {
  const head = (name: string) => container.read(["head", "-c", "500000", name], { cwd, signal });
  const [names, packageJson, pnpmLock, yarnLock] = await Promise.all([
    container.read(["ls", "-A1"], { cwd, signal }),
    head("package.json"),
    head("pnpm-lock.yaml"),
    head("yarn.lock"),
  ]);
  return planBuild({ names: (names ?? "").split("\n"), packageJson, pnpmLock, yarnLock });
}

/**
 * Finds the folder to publish. After a build, that is the folder containing an index.html
 * written during the build, so any configured output folder works. For plain HTML it is the
 * folder that has the index.html.
 */
export async function findOutput(
  container: BuildContainer,
  cwd: string,
  options: { built: boolean; signal: AbortSignal },
): Promise<string> {
  const usual = options.built ? ["dist", "build", "out"] : [".", "public", "dist"];
  for (const folder of usual) {
    if ((await container.read(["test", "-L", folder], { cwd, signal: options.signal })) !== null) {
      throw new BuildError(`The output folder "${folder}" is a symlink, which is not allowed`);
    }
  }
  const listing = await container.read(
    [
      "find", ".", "-maxdepth", "4",
      "(", "-name", "node_modules", "-o", "-name", ".git", ")", "-prune", "-o",
      "-type", "f", "-name", "index.html",
      ...(options.built ? ["-newer", "/workspace/build-started"] : []),
      "-print",
    ],
    { cwd, signal: options.signal },
  );
  const folders = (listing ?? "")
    .split("\n")
    .filter(Boolean)
    .map((file) => file.slice(2, -"/index.html".length) || ".")
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));

  const found = usual.find((folder) => folders.includes(folder));
  if (found) return found;
  if (options.built && folders[0]) return folders[0];
  throw new BuildError(
    options.built
      ? "The build finished but did not create an index.html"
      : "Nothing to deploy: no build script in package.json and no index.html",
  );
}
