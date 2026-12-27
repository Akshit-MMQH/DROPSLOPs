"use client";

import { useActionState } from "react";
import { deploy } from "./actions";

export function DeployForm() {
  const [error, action, pending] = useActionState(deploy, null);
  return (
    <form action={action}>
      <label>
        GitHub repository{" "}
        <input name="repoUrl" size={50} required placeholder="https://github.com/owner/repo" />
      </label>{" "}
      <button disabled={pending}>{pending ? "Starting…" : "Deploy"}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
