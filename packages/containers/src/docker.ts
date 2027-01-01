import { type ChildProcess, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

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

export interface ExecOptions {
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

export async function removeContainers(names: string[]): Promise<void> {
  if (names.length === 0) return;
  try {
    await docker(["rm", "--force", "--volumes", ...names]);
  } catch (error) {
    // Already gone, or already being removed because of --rm.
    if (!/No such container|already in progress/.test(String(error))) throw error;
  }
}

/** A running container with a /workspace folder. */
export class Container {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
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
