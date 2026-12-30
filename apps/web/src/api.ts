import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sessionCookie } from "./session-cookie";
import { readSettings } from "./settings";

/** Calls the API as the visitor. The API decides what they can see and do. */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = (await cookies()).get(sessionCookie(readSettings()))?.value;
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  return fetch(new URL(path, process.env.API_URL), { cache: "no-store", ...init, headers });
}

/** Reads something for a page. Returns null for a 404, and throws if the API is down. */
export async function apiGet<T>(path: string): Promise<T | null> {
  const response = await apiFetch(path, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 401) redirect("/login");
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The API returned HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** Null if the visitor is not signed in. The name is null if nobody has to sign in here. */
export async function getUser(): Promise<{ login: string | null } | null> {
  try {
    const response = await apiFetch("/me", { signal: AbortSignal.timeout(4000) });
    return response.ok ? ((await response.json()) as { login: string | null }) : null;
  } catch {
    return null;
  }
}

/** Passes an answer of the API on to the browser. */
export async function forward(path: string, init?: RequestInit): Promise<Response> {
  try {
    const response = await apiFetch(path, init);
    if (response.status === 204) return new Response(null, { status: 204 });
    return Response.json(await response.json(), { status: response.status });
  } catch {
    return Response.json({ error: "The API could not be reached. Try again." }, { status: 502 });
  }
}
