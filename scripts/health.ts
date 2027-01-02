import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { loadEnv } from "@dropslop/config";
import type { HealthReport } from "@dropslop/services";

const NO_ANSWER = "no valid response";

/** Prints the health of every app. Returns true only if all of them pass, or with `any`, if one answers. */
export async function checkApps({ quiet = false, any = false } = {}) {
  const env = loadEnv(["WEB_PORT", "API_PORT", "WORKER_PORT", "SITES_PORT", "WORKSPACE_MANAGER_PORT", "WORKSPACE_GATEWAY_PORT"]);
  const apps = {
    web: env.WEB_PORT,
    api: env.API_PORT,
    worker: env.WORKER_PORT,
    sites: env.SITES_PORT,
    "workspace-manager": env.WORKSPACE_MANAGER_PORT,
    "workspace-gateway": env.WORKSPACE_GATEWAY_PORT,
  };

  const results = await Promise.all(
    Object.entries(apps).map(async ([name, port]) => {
      const url = `http://127.0.0.1:${port}`;
      try {
        const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(10_000) });
        const report = (await response.json()) as HealthReport;
        // The name check catches an unrelated program answering on this port.
        const ok = response.ok && report.status === "ok" && report.service === name;
        const checks = Object.entries(report.checks).map(([check, status]) => `${check}: ${status}`);
        return { name, url, ok, detail: checks.join(", ") };
      } catch {
        return { name, url, ok: false, detail: NO_ANSWER };
      }
    }),
  );

  if (any) return results.some(({ detail }) => detail !== NO_ANSWER);
  const healthy = results.every((result) => result.ok);
  if (healthy || !quiet) {
    for (const { name, url, ok, detail } of results) {
      console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(17)} ${url}  (${detail})`);
    }
  }
  return healthy;
}

/** Waits until every app is healthy. If that takes too long, it prints what is wrong and returns false. */
export async function waitForApps(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!(await checkApps({ quiet: true }))) {
    if (Date.now() > deadline) return checkApps();
    await sleep(1000);
  }
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = (await checkApps()) ? 0 : 1;
}
