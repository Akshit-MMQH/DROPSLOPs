"use client";

import { useState, useTransition } from "react";
import { deploy } from "../actions";
import type { DeploymentDetail } from "../types";

/** Asks for a repository, starts its deployment and hands it over. `compact` folds the optional branch away. */
export function DeployForm({
  compact = false,
  onStarted,
}: {
  compact?: boolean;
  onStarted: (deployment: DeploymentDetail) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const branch = (
    <div className="field">
      <label htmlFor="branch">
        Branch <span>(optional, the default branch if empty)</span>
      </label>
      <input id="branch" name="branch" autoComplete="off" spellCheck={false} />
    </div>
  );

  return (
    <form
      className={compact ? "deploy-form compact" : "deploy-form"}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        start(async () => {
          const result = await deploy(String(data.get("repoUrl")), String(data.get("branch")));
          if ("error" in result) return setError(result.error);
          setError(null);
          onStarted(result.deployment);
        });
      }}
    >
      <div className="field main">
        <label htmlFor="repoUrl">Repository URL</label>
        <input
          id="repoUrl"
          name="repoUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoFocus={!compact}
          required
          placeholder="https://github.com/owner/repo"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "deploy-error" : undefined}
        />
      </div>
      {!compact && branch}
      <button type="submit" className="button primary" disabled={pending}>
        {pending ? "Finding it…" : "Deploy"}
      </button>
      {error && (
        <p id="deploy-error" role="alert" ref={(message) => message?.scrollIntoView({ block: "nearest" })}>
          {error}
        </p>
      )}
      {compact && (
        <details>
          <summary>Choose a branch</summary>
          {branch}
        </details>
      )}
    </form>
  );
}
