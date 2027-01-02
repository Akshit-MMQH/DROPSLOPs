import { type ChildProcess, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const BUILDER_IMAGE = "dropslop-builder:5";
const NETWORK = "dropslop-builds";
const PROXY = "http://build-proxy:3128";
const WORKER_LABEL = "dropslop.worker";
/** Extra container lifetime after the build's time limit. Normally the worker removes it first. */
const LIFETIME_MARGIN_SECONDS = 60;

export interface Limits {
  timeoutSeconds: number;
  cpus: number;
  memoryMb: number;
  diskMb: number;
  outputMb: number;
  cacheMb: number;
  /** Another Docker runtime, such as gVisor's "runsc". */
  runtime?: string | undefined;
}

/**
 * Runs a command with extra environment variables, which it reads from its input. As arguments of
 * `docker exec` they would show up in this machine's process list.
 */
const WITH_VARIABLES = `
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk)).on("end", () => {
    const [command, ...args] = process.argv.slice(1);
    const env = { ...process.env, ...JSON.parse(Buffer.concat(chunks)) };
    const child = require("node:child_process").spawn(command, args, { env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", (error) => { console.error(error.message); process.exit(127); });
    child.on("exit", (code) => process.exit(code ?? 1));
  });`;

interface ExecOptions {
  cwd?: string;
  signal?: AbortSignal;
  /** Environment variables for this command only. */
  variables?: Record<string, string>;
  /** Called with raw chunks. Await-free, so callers must keep up or drop data. */
  onOutput?: (stream: "stdout" | "stderr", chunk: Buffer) => void;
}

function startDocker(args: string[], signal?: AbortSignal, input: "ignore" | "pipe" = "ignore"): ChildProcess {
  return spawn("docker", args, { stdio: [input, "pipe", "pipe"], windowsHide: true, signal });
}

function waitForExit(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
}

/** Runs a docker command and returns its output. Throws if it fails. */
export async function docker(args: string[], signal?: AbortSignal): Promise<string> {
  const child = startDocker(args, signal);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => (stdout += chunk));
  child.stderr?.on("data", (chunk) => (stderr += chunk));
  const code = await waitForExit(child);
  if (code !== 0) throw new Error(`docker ${args[0]} failed: ${stderr.trim()}`);
  return stdout.trim();
}

/**
 * A disposable container for one build. Every file of the build lives in its memory-backed
 * /workspace, so removing the container removes everything and nothing is written to this machine.
 */
export class BuildContainer {
  readonly name: string;

  private constructor(name: string) {
    this.name = name;
  }

  static async start(options: {
    deploymentId: string;
    workerId: string;
    limits: Limits;
    signal: AbortSignal;
  }): Promise<BuildContainer> {
    const { limits } = options;
    const container = new BuildContainer(`dropslop-build-${options.deploymentId}`);
    const env = {
      CI: "true",
      HOME: "/workspace/home",
      COREPACK_HOME: "/workspace/home/corepack",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      GIT_TERMINAL_PROMPT: "0",
      HTTP_PROXY: PROXY,
      HTTPS_PROXY: PROXY,
      http_proxy: PROXY,
      https_proxy: PROXY,
      YARN_HTTP_PROXY: PROXY,
      YARN_HTTPS_PROXY: PROXY,
      NODE_USE_ENV_PROXY: "1",
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    };
    try {
      await docker(
        [
          "run",
          "--detach",
          "--rm",
          "--init",
          "--pull=never",
          `--name=${container.name}`,
          `--label=${WORKER_LABEL}=${options.workerId}`,
          "--user=1000:1000",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--read-only",
          `--tmpfs=/workspace:rw,exec,nosuid,nodev,mode=0700,uid=1000,gid=1000,size=${limits.diskMb}m`,
          "--tmpfs=/tmp:rw,exec,nosuid,nodev,mode=1777,size=256m",
          `--cpus=${limits.cpus}`,
          `--memory=${limits.memoryMb}m`,
          `--memory-swap=${limits.memoryMb}m`, // Same as the memory limit, which disables swap
          "--pids-limit=512",
          "--ulimit=core=0",
          ...(limits.runtime ? [`--runtime=${limits.runtime}`] : []),
          `--network=${NETWORK}`,
          "--log-driver=none",
          "--workdir=/workspace",
          ...Object.entries(env).map(([key, value]) => `--env=${key}=${value}`),
          BUILDER_IMAGE,
          // The container ends itself, even if the worker is gone.
          "sleep",
          String(limits.timeoutSeconds + LIFETIME_MARGIN_SECONDS),
        ],
        options.signal,
      );
    } catch (error) {
      // An aborted `docker run` may still have created the container.
      await container.remove();
      throw error;
    }
    return container;
  }

  /** Runs a command in the container and returns its exit code. */
  async exec(command: string[], options: ExecOptions = {}): Promise<number> {
    const { variables = {} } = options;
    const hasVariables = Object.keys(variables).length > 0;
    const child = hasVariables
      ? this.spawn(["node", "-e", WITH_VARIABLES, ...command], options, "pipe")
      : this.spawn(command, options);
    child.stdin?.on("error", () => {}); // The command is already gone. Its exit code tells why.
    child.stdin?.end(JSON.stringify(variables));
    child.stdout?.on("data", (chunk) => options.onOutput?.("stdout", chunk));
    child.stderr?.on("data", (chunk) => options.onOutput?.("stderr", chunk));
    return waitForExit(child);
  }

  /** Runs a command that reads the given data, and returns its exit code. */
  async write(command: string[], input: Readable, options: ExecOptions = {}): Promise<number> {
    const child = this.spawn(command, options, "pipe");
    child.stdout?.resume();
    child.stderr?.resume();
    const exit = waitForExit(child);
    exit.catch(() => {}); // Handled below. An abort could reject it before that.
    await pipeline(input, child.stdin as Writable);
    return exit;
  }

  /**
   * Runs a short command and returns at most 1 MB of its output. Null if it fails, unless `partial`
   * says that some output is better than none.
   */
  async read(command: string[], options: ExecOptions & { partial?: boolean } = {}): Promise<string | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    const code = await this.exec(command, {
      ...options,
      onOutput(stream, chunk) {
        size += chunk.length;
        if (stream === "stdout" && size <= 1_000_000) chunks.push(chunk);
      },
    });
    return code === 0 || options.partial ? Buffer.concat(chunks).toString("utf8") : null;
  }

  /** Runs a command and hands over its output as a stream. */
  stream(command: string[], options: ExecOptions = {}): { output: Readable; exit: Promise<number> } {
    const child = this.spawn(command, options);
    child.stderr?.resume();
    if (!child.stdout) throw new Error("docker exec has no output stream");
    return { output: child.stdout, exit: waitForExit(child) };
  }

  /** Explains a failed command if the container hit one of its limits. */
  async limitReached(limits: Limits): Promise<string | null> {
    const events = await this.read(["cat", "/sys/fs/cgroup/memory.events"]);
    if (/^oom_kill [1-9]/m.test(events ?? "")) {
      return `it ran out of memory (limit ${limits.memoryMb} MB)`;
    }
    const free = await this.read(["df", "--output=avail", "/workspace"]);
    if (free !== null && Number(free.trim().split("\n").at(-1)) < 1024) {
      return `it ran out of disk space (limit ${limits.diskMb} MB)`;
    }
    return null;
  }

  async remove(): Promise<void> {
    await removeContainers([this.name]);
  }

  private spawn(
    command: string[],
    { cwd = "/workspace", signal }: ExecOptions,
    input: "ignore" | "pipe" = "ignore",
  ): ChildProcess {
    const interactive = input === "pipe" ? ["--interactive"] : [];
    return startDocker(["exec", ...interactive, `--workdir=${cwd}`, this.name, ...command], signal, input);
  }
}

async function removeContainers(names: string[]): Promise<void> {
  if (names.length === 0) return;
  try {
    await docker(["rm", "--force", "--volumes", ...names]);
  } catch (error) {
    // Already gone, or already being removed because of --rm.
    if (!/No such container|already in progress/.test(String(error))) throw error;
  }
}

/**
 * Refuses to build on a network from which build code could reach this machine. An internal network
 * is not enough: it still gives this machine an address on it, unless its gateway is isolated.
 */
export async function checkNetwork(name = NETWORK): Promise<void> {
  const [internal, gateway] = JSON.parse(
    await docker(["network", "inspect", name, "--format",
      '[{{json .Internal}}, {{json (index .Options "com.docker.network.bridge.gateway_mode_ipv4")}}]']),
  );
  if (internal !== true || gateway !== "isolated") {
    throw new Error(`The Docker network ${name} is not isolated. Run \`docker compose up --detach\` to replace it.`);
  }
}

/** Removes the build containers left behind by a worker that crashed. */
export async function removeLeftoverContainers(workerId: string): Promise<void> {
  const ids = await docker(["ps", "-aq", `--filter=label=${WORKER_LABEL}=${workerId}`]);
  await removeContainers(ids.split("\n").filter(Boolean));
}
