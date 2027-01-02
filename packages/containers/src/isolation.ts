// How every container that runs code from a repository is locked down. Builds and workspaces both use this.
import { docker } from "./docker.ts";

/** Raise the number here and in docker-compose.yml after a change in docker/builder, apps/workspace-agent or packages/shared. */
export const BUILDER_IMAGE = "dropslop-builder:3";

const GATEWAY_MODE = "com.docker.network.bridge.gateway_mode_ipv4";
/** For `docker network create`. What these do is explained in docker-compose.yml. */
export const ISOLATED_NETWORK = ["--internal", "--ipv6=false", `--opt=${GATEWAY_MODE}=isolated`];

export interface Isolation {
  network: string;
  /** The name that the proxy has on this network. */
  proxy: string;
  cpus: number;
  memoryMb: number;
  /** Another Docker runtime, such as gVisor's "runsc". */
  runtime?: string | undefined;
  env?: Record<string, string>;
}

/** Options for `docker run`. Only /tmp can be written to, until the caller adds a /workspace. */
export function isolate({ network, proxy, cpus, memoryMb, runtime, env = {} }: Isolation): string[] {
  const address = `http://${proxy}:3128`;
  const variables = {
    HOME: "/workspace/home",
    COREPACK_HOME: "/workspace/home/corepack",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    GIT_TERMINAL_PROMPT: "0",
    HTTP_PROXY: address,
    HTTPS_PROXY: address,
    http_proxy: address,
    https_proxy: address,
    YARN_HTTP_PROXY: address,
    YARN_HTTPS_PROXY: address,
    NODE_USE_ENV_PROXY: "1",
    ...env,
  };
  return [
    "--init",
    "--pull=never",
    "--user=1000:1000",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs=/tmp:rw,exec,nosuid,nodev,mode=1777,size=256m",
    `--cpus=${cpus}`,
    `--memory=${memoryMb}m`,
    `--memory-swap=${memoryMb}m`, // Same as the memory limit, which disables swap
    "--pids-limit=512",
    "--ulimit=core=0",
    ...(runtime ? [`--runtime=${runtime}`] : []),
    `--network=${network}`,
    "--log-driver=none",
    "--workdir=/workspace",
    ...Object.entries(variables).map(([key, value]) => `--env=${key}=${value}`),
  ];
}

/**
 * Refuses a network from which untrusted code could reach this machine. An internal network is not
 * enough: it still gives this machine an address on it, unless its gateway is isolated.
 */
export async function checkNetwork(name: string): Promise<void> {
  const [internal, gateway] = JSON.parse(
    await docker(["network", "inspect", name, "--format", `[{{json .Internal}}, {{json (index .Options "${GATEWAY_MODE}")}}]`]),
  );
  if (internal !== true || gateway !== "isolated") throw new Error(`The Docker network ${name} is not isolated`);
}
