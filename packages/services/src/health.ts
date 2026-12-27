const TIMEOUT_MS = 2000;

export interface HealthReport {
  service: string;
  status: "ok" | "error";
  checks: Record<string, "ok" | "error">;
}

export type Check = (signal: AbortSignal) => Promise<unknown>;

/** Runs every check in parallel. A check that takes longer than two seconds fails. */
export async function runChecks(
  service: string,
  checks: Record<string, Check>,
): Promise<HealthReport> {
  const results = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      const timeout = new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("timed out")), { once: true });
      });
      try {
        await Promise.race([check(signal), timeout]);
        return [name, "ok"] as const;
      } catch (error) {
        // Details go to the log, not the response, because they can include hostnames.
        console.error(`health check "${name}" failed:`, error instanceof Error ? error.message : error);
        return [name, "error"] as const;
      }
    }),
  );
  return {
    service,
    status: results.every(([, status]) => status === "ok") ? "ok" : "error",
    checks: Object.fromEntries(results),
  };
}
