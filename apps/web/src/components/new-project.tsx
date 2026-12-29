"use client";

import { useState, useTransition } from "react";
import { deploy } from "../actions";
import type { DeploymentDetail } from "../types";
import { DeploymentView } from "./deployment-view";

/** The form turns into the deployment it started, so you can follow it to the live site right here. */
export function NewProject() {
  const [deployment, setDeployment] = useState<DeploymentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (deployment) return <DeploymentView initial={deployment} />;

  return (
    <div className="narrow">
      <h1>New project</h1>
      <p className="lead">
        Deploy a public GitHub repository. Vite, React and plain HTML sites work without any setup.
      </p>
      <form
        className="new"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          start(async () => {
            const result = await deploy(String(form.get("repoUrl")), String(form.get("branch")));
            if ("error" in result) return setError(result.error);
            setDeployment(result.deployment);
            // So that a refresh, or a copied link, leads to this deployment.
            window.history.replaceState(null, "", `/deployments/${result.deployment.id}`);
          });
        }}
      >
        <label htmlFor="repoUrl">Repository URL</label>
        <input
          id="repoUrl"
          name="repoUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          required
          placeholder="https://github.com/owner/repo"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "deploy-error" : undefined}
        />
        <label htmlFor="branch">
          Branch <span>(optional, the default branch if empty)</span>
        </label>
        <input id="branch" name="branch" autoComplete="off" spellCheck={false} />
        {error && (
          <p id="deploy-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Finding the repository…" : "Deploy"}
        </button>
      </form>
    </div>
  );
}
