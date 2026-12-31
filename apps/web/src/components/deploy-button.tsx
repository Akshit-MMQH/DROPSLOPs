"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deploy } from "../actions";

/** Deploys the newest commit of a branch, and opens that deployment. */
export function DeployButton({ repoUrl, branch, primary }: { repoUrl: string; branch: string; primary?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="deploy">
      <button
        type="button"
        className={primary ? "button primary" : "button"}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await deploy(repoUrl, branch);
            if ("error" in result) setError(result.error);
            else router.push(`/deployments/${result.deployment.id}`);
          })
        }
      >
        {pending ? "Starting…" : "Deploy latest commit"}
      </button>
      {error && <span role="alert">{error}</span>}
    </span>
  );
}
