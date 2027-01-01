import { BUILDER_IMAGE, Container, docker, isolate, removeContainers } from "@dropslop/containers";

export const BUILD_NETWORK = "dropslop-builds";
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
 * A disposable container for one build. Every file of the build lives in its memory-backed
 * /workspace, so removing the container removes everything and nothing is written to this machine.
 */
export class BuildContainer extends Container {
  static async start(options: {
    deploymentId: string;
    workerId: string;
    limits: Limits;
    signal: AbortSignal;
  }): Promise<BuildContainer> {
    const { limits } = options;
    const container = new BuildContainer(`dropslop-build-${options.deploymentId}`);
    try {
      await docker(
        [
          "run",
          "--detach",
          "--rm",
          `--name=${container.name}`,
          `--label=${WORKER_LABEL}=${options.workerId}`,
          ...isolate({
            network: BUILD_NETWORK,
            proxy: "build-proxy",
            cpus: limits.cpus,
            memoryMb: limits.memoryMb,
            runtime: limits.runtime,
            env: {
              CI: "true",
              npm_config_audit: "false",
              npm_config_fund: "false",
              npm_config_update_notifier: "false",
            },
          }),
          `--tmpfs=/workspace:rw,exec,nosuid,nodev,mode=0700,uid=1000,gid=1000,size=${limits.diskMb}m`,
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
}

/** Removes the build containers left behind by a worker that crashed. */
export async function removeLeftoverContainers(workerId: string): Promise<void> {
  const ids = await docker(["ps", "-aq", `--filter=label=${WORKER_LABEL}=${workerId}`]);
  await removeContainers(ids.split("\n").filter(Boolean));
}
