import type { HealthReport } from "@dropslop/services";

/** Returns null when the API cannot be reached. */
export async function getApiHealth(): Promise<HealthReport | null> {
  try {
    const response = await fetch(`${process.env.API_URL}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    return (await response.json()) as HealthReport;
  } catch {
    return null;
  }
}
