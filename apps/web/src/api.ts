import "server-only";

/** Reads from the API. Returns null for a 404, and throws if the API is down. */
export async function apiGet<T>(path: string): Promise<T | null> {
  const response = await fetch(`${process.env.API_URL}${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The API returned HTTP ${response.status}`);
  return (await response.json()) as T;
}
