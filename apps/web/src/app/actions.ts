"use server";

import { redirect } from "next/navigation";

/** Returns an error message, or opens the new deployment. */
export async function deploy(_previous: string | null, form: FormData): Promise<string | null> {
  let result: { id?: string; error?: string };
  try {
    const response = await fetch(`${process.env.API_URL}/deployments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoUrl: String(form.get("repoUrl") ?? "").trim() }),
    });
    result = await response.json();
  } catch {
    return "The API could not be reached";
  }
  if (result.error || !result.id) return result.error ?? "The deployment could not be created";
  redirect(`/deployments/${result.id}`);
}
