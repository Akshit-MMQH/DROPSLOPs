"use server";

import { apiGet } from "./api";
import type { DeploymentDetail } from "./types";

export type DeployResult = { deployment: DeploymentDetail } | { error: string };

/** Starts a deployment of the newest commit on a branch, or on the default branch. */
export async function deploy(repoUrl: string, branch?: string): Promise<DeployResult> {
  try {
    const response = await fetch(`${process.env.API_URL}/deployments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoUrl: String(repoUrl).trim(), branch: branch ? String(branch).trim() : undefined }),
    });
    const result = (await response.json()) as { id?: string; error?: string };
    if (result.error || !result.id) {
      return { error: result.error ?? "The deployment could not be created. Try again." };
    }
    const deployment = await apiGet<DeploymentDetail>(`/deployments/${result.id}`);
    return deployment ? { deployment } : { error: "The deployment was created, but could not be loaded." };
  } catch {
    return { error: "The API could not be reached. Check that it is running, then try again." };
  }
}
