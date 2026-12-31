"use client";

import { useState, useTransition } from "react";
import { deleteProject } from "../actions";

export function DeleteProject({ slug, name }: { slug: string; name: string }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <section className="part light delete" aria-labelledby="delete-title">
      <div className="columns">
        <h2 id="delete-title" className="title">
          Delete project
        </h2>
        <p className="text">
          Takes the site offline right away, and deletes its deployments, logs and variables. The repository on GitHub
          stays as it is.
        </p>
        <div>
          {asking ? (
            <div className="buttons">
              <button type="button" className="button" onClick={() => setAsking(false)}>
                Keep it
              </button>
              <button
                type="button"
                className="button primary"
                autoFocus
                disabled={pending}
                onClick={() => start(async () => setError((await deleteProject(slug))?.error ?? null))}
              >
                {pending ? "Deleting…" : `Delete ${name} for good`}
              </button>
            </div>
          ) : (
            <button type="button" className="button" onClick={() => setAsking(true)}>
              Delete project
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    </section>
  );
}
