"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { apiFetch } from "./api";
import { cookieOptions, sessionCookie } from "./session-cookie";
import { readSettings } from "./settings";
import type { DeploymentDetail } from "./types";

export type DeployResult = { deployment: DeploymentDetail } | { error: string };

const UNREACHABLE = "The API could not be reached. Check that it is running, then try again.";

/** Starts a deployment of the newest commit on a branch, or on the default branch. */
export async function deploy(repoUrl: string, branch?: string): Promise<DeployResult> {
  try {
    const response = await apiFetch("/deployments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoUrl: String(repoUrl).trim(), branch: branch ? String(branch).trim() : undefined }),
    });
    const result = (await response.json()) as { id?: string; error?: string };
    if (result.error || !result.id) {
      return { error: result.error ?? "The deployment could not be created. Try again." };
    }
    const saved = await apiFetch(`/deployments/${result.id}`);
    if (!saved.ok) return { error: "The deployment was created, but could not be loaded." };
    return { deployment: (await saved.json()) as DeploymentDetail };
  } catch {
    return { error: UNREACHABLE };
  }
}

/** Takes a site offline and forgets the project. Only returns if that did not work. */
export async function deleteProject(slug: string): Promise<{ error: string }> {
  try {
    const response = await apiFetch(`/projects/${encodeURIComponent(String(slug))}`, { method: "DELETE" });
    if (!response.ok) return { error: ((await response.json()) as { error: string }).error };
  } catch {
    return { error: UNREACHABLE };
  }
  redirect("/");
}

export async function signOut() {
  // If the API is down, the session stays valid until it expires, but this browser forgets it.
  await apiFetch("/sessions/current", { method: "DELETE" }).catch(() => {});
  const settings = readSettings();
  (await cookies()).set(sessionCookie(settings), "", { ...cookieOptions(settings), maxAge: 0 });
  redirect("/login");
}
