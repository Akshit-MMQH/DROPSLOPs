import { setTimeout as sleep } from "node:timers/promises";
import {
  BUILDER_IMAGE,
  checkNetwork,
  Container,
  docker,
  ISOLATED_NETWORK,
  isolate,
  removeContainers,
} from "@dropslop/containers";

const MANAGER_LABEL = "dropslop.workspace-manager";
const WORKSPACE_LABEL = "dropslop.workspace";
/** What the proxy is called inside the network of each workspace. */
const PROXY_ALIAS = "workspace-proxy";
/** Keeps a workspace from filling the disk between two measurements. */
const WRITE_MB_PER_SECOND = 50;

/**
 * The container lives as long as `sleep`, and its exit code says whether the time was up. The agent runs
 * next to it, and is started again whenever it ends, because the code in the workspace can stop it.
 */
const MAIN = 'while :; do node /opt/dropslop/apps/workspace-agent/src/index.ts; sleep 1; done & exec sleep "$1"';

const isId = (text: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(text);
const lines = (text: string) => text.split("\n").filter(Boolean);

export interface WorkspaceLimits {
  cpus: number;
  memoryMb: number;
  diskMb: number;
  maxHours: number;
  /** Another Docker runtime, such as gVisor's "runsc". */
  runtime?: string | undefined;
}

export interface Disk {
  usedMb: number;
  files: number;
  /** What is left on the whole disk. */
  freeMb: number;
  /** The disk that the volume is on. Null if it cannot be told, for example with Btrfs. */
  device: string | null;
}

/**
 * Prints the four values of `Disk`. A limit for writing only works for whole disks, so for a
 * partition, this prints the disk it is on.
 */
const MEASURE = `
  du --summarize --block-size=1M /workspace | cut -f1
  du --summarize --inodes /workspace | cut -f1
  df --output=avail --block-size=1M /workspace | tail -n 1
  device=/sys/dev/block/$(stat --format=%Hd:%Ld /workspace)
  if [ -e "$device/partition" ]; then device=$device/..; fi
  if [ -e "$device" ]; then basename "$(readlink -f "$device")"; fi`;

/** What Docker has for one workspace: a container, a network and a volume, which all have the same name. */
export class Box {
  readonly name: string;
  private readonly id: string;
  private readonly managerId: string;

  constructor(id: string, managerId: string) {
    this.name = `dropslop-workspace-${id}`;
    this.id = id;
    this.managerId = managerId;
  }

  /** Removes everything apart from the volume, and that too if `volume` is set. */
  async remove({ volume }: { volume: boolean }): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.removeContainers();
        await this.removeNetwork();
        if (volume) await this.removeVolume();
        return;
      } catch (error) {
        // Docker may still be removing a container, or creating one that was asked for before a crash.
        if (attempt === 10 || !/is in use|active endpoints/.test(String(error))) throw error;
        await sleep(500);
      }
    }
  }

  async createVolume(): Promise<void> {
    await docker(["volume", "create", ...this.labels(), this.name]);
  }

  async hasVolume(): Promise<boolean> {
    return (await docker(["volume", "ls", "--quiet", ...this.filters()])) !== "";
  }

  async removeVolume(): Promise<void> {
    for (const name of lines(await docker(["volume", "ls", "--quiet", ...this.filters()]))) {
      await docker(["volume", "rm", "--force", name]);
    }
  }

  async createNetwork(): Promise<void> {
    if ((await this.networks()).length === 0) {
      const create = ["network", "create", ...ISOLATED_NETWORK, ...this.labels(), this.name];
      // A command from before a crash may have been faster.
      await docker(create).catch((error) => {
        if (!/already exists/.test(String(error))) throw error;
      });
    }
    await checkNetwork(this.name);
  }

  async removeNetwork(): Promise<void> {
    for (const network of await this.networks()) {
      try {
        for (const container of await containersOn(network)) {
          await docker(["network", "disconnect", "--force", network, container]).catch(() => {}); // It may be gone
        }
        await docker(["network", "rm", network]);
      } catch (error) {
        // A command from before a crash may have been faster.
        if (!/not found|No such network/i.test(String(error))) throw error;
      }
    }
  }

  /** Does nothing if the proxy is connected. It no longer is after it was replaced. */
  async connectProxy(proxy: string): Promise<void> {
    if ((await containersOn(this.name)).includes(proxy)) return;
    await docker(["network", "connect", `--alias=${PROXY_ALIAS}`, this.name, proxy]);
  }

  /** Starts the container. It ends itself after the longest time a workspace may be awake. */
  async start(limits: WorkspaceLimits, { device }: Disk, signal: AbortSignal): Promise<Container> {
    const run = [
      "run",
      "--detach",
      `--name=${this.name}`,
      ...this.labels(),
      ...isolate({
        network: this.name,
        proxy: PROXY_ALIAS,
        cpus: limits.cpus,
        memoryMb: limits.memoryMb,
        runtime: limits.runtime,
      }),
      `--mount=type=volume,source=${this.name},target=/workspace`,
      ...(device ? [`--device-write-bps=/dev/${device}:${WRITE_MB_PER_SECOND}mb`] : []),
      BUILDER_IMAGE,
      "sh",
      "-c",
      MAIN,
      "sh",
      String(Math.ceil(limits.maxHours * 60 * 60)),
    ];
    try {
      await docker(run, signal);
    } catch (error) {
      // A `docker run` from before a crash may have been faster. Its container could still be cloning.
      if (!/already in use/.test(String(error))) throw error;
      await this.removeContainers();
      await docker(run, signal);
    }
    return new Container(this.name);
  }

  /** Null if there is no container. */
  async state(): Promise<{ running: boolean; exitCode: number; outOfMemory: boolean } | null> {
    try {
      const [running, exitCode, outOfMemory] = JSON.parse(
        await docker(["container", "inspect", "--format", "[{{.State.Running}}, {{.State.ExitCode}}, {{.State.OOMKilled}}]", this.name]),
      );
      return { running, exitCode, outOfMemory };
    } catch (error) {
      if (/No such container/i.test(String(error))) return null;
      throw error;
    }
  }

  async removeContainers(): Promise<void> {
    await removeContainers(lines(await docker(["ps", "--all", "--quiet", ...this.filters()])));
  }

  /**
   * Measures the volume in a container of its own. Code in the workspace could stop or slow down
   * anything that runs next to it. This one is root with the right to read every folder, because
   * otherwise files could be hidden from it. It runs nothing from the volume.
   */
  async measure(signal: AbortSignal): Promise<Disk> {
    const name = `${this.name}-disk`;
    await removeContainers([name]); // Left behind if the manager was killed
    let output: string;
    try {
      output = await docker(
        [
          "run",
          "--rm",
          "--pull=never",
          `--name=${name}`,
          ...this.labels(),
          "--network=none",
          "--user=0:0",
          "--cap-drop=ALL",
          "--cap-add=DAC_READ_SEARCH",
          "--security-opt=no-new-privileges",
          "--read-only",
          "--cpus=1",
          "--memory=256m",
          "--memory-swap=256m",
          "--pids-limit=32",
          "--log-driver=none",
          "--workdir=/",
          `--mount=type=volume,source=${this.name},target=/workspace,readonly`,
          BUILDER_IMAGE,
          "sh",
          "-c",
          MEASURE,
        ],
        signal,
      );
    } catch (error) {
      await removeContainers([name]);
      throw error;
    }
    const [usedMb, files, freeMb, device = null] = output.split("\n").map((line) => line.trim());
    const disk = { usedMb: Number(usedMb), files: Number(files), freeMb: Number(freeMb), device };
    if (!usedMb || !files || !freeMb || [disk.usedMb, disk.files, disk.freeMb].some(Number.isNaN)) {
      throw new Error(`The volume could not be measured: ${JSON.stringify(output)}`);
    }
    return disk;
  }

  private async networks(): Promise<string[]> {
    return lines(await docker(["network", "ls", "--quiet", ...this.filters()]));
  }

  private labels(): string[] {
    return [`--label=${MANAGER_LABEL}=${this.managerId}`, `--label=${WORKSPACE_LABEL}=${this.id}`];
  }

  private filters(): string[] {
    return [`--filter=label=${MANAGER_LABEL}=${this.managerId}`, `--filter=label=${WORKSPACE_LABEL}=${this.id}`];
  }
}

async function containersOn(network: string): Promise<string[]> {
  const names = await docker(["network", "inspect", network, "--format", "{{range .Containers}}{{println .Name}}{{end}}"]);
  return lines(names);
}

/** The ids of all workspaces that Docker has something for, as far as it belongs to this manager. */
export async function listBoxes(managerId: string): Promise<{ containers: Set<string>; networks: Set<string>; volumes: Set<string> }> {
  const list = async (command: string[]) => {
    const format = `--format={{.Label "${WORKSPACE_LABEL}"}}`;
    const output = await docker([...command, `--filter=label=${MANAGER_LABEL}=${managerId}`, format]);
    return new Set(lines(output).filter(isId));
  };
  const [containers, networks, volumes] = await Promise.all([
    list(["ps", "--all"]),
    list(["network", "ls"]),
    list(["volume", "ls"]),
  ]);
  return { containers, networks, volumes };
}
