"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import type { ProjectDetail } from "../types";
import { TimeAgo } from "./time-ago";

/** Build tools put variables with these prefixes into the JavaScript that visitors download. */
const PUBLIC_PREFIX = /^(VITE_|REACT_APP_|NEXT_PUBLIC_|PUBLIC_|GATSBY_)/;

export function Variables({ slug, variables }: { slug: string; variables: ProjectDetail["variables"] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const valueField = useRef<HTMLTextAreaElement>(null);
  const replaces = variables.some((variable) => variable.name === name);

  async function send(method: "PUT" | "DELETE", target: string, done: string, body?: object) {
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      const response = await fetch(`/api/projects/${slug}/variables/${encodeURIComponent(target)}`, {
        method,
        ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      });
      if (!response.ok) {
        const result = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(result.error);
      }
      setMessage(done);
      router.refresh();
      return true;
    } catch (failure) {
      setError((failure instanceof Error && failure.message) || "That did not work. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!(await send("PUT", name, `${name} saved. The next deployment will use it.`, { value }))) return;
    // The value now only exists encrypted, and cannot be shown again.
    setName("");
    setValue("");
  }

  return (
    <section className="variables" aria-labelledby="variables-title">
      <h2 id="variables-title">Environment variables</h2>
      <p className="lead">
        Available while installing and building. Values are encrypted and cannot be viewed again after you
        save them.
      </p>
      <div className="warning" role="note">
        <h3>Do not use secrets that visitors must not see</h3>
        <p>
          This is a static site, so everything the build writes to its output is public. Vite copies
          every <code>VITE_</code> variable that your code uses into the JavaScript, where anyone can
          read it.
        </p>
      </div>

      {variables.length === 0 ? (
        <p className="none">No variables yet.</p>
      ) : (
        <ul className="rows">
          {variables.map((variable) => (
            <li key={variable.name}>
              <div className="who">
                <code>{variable.name}</code>
                {PUBLIC_PREFIX.test(variable.name) && <span className="public">Public in most builds</span>}
              </div>
              <span className="saved">
                Saved <TimeAgo time={variable.updatedAt} />
              </span>
              <div className="buttons">
                {deleting === variable.name ? (
                  <>
                    <button type="button" className="plain" onClick={() => setDeleting(null)}>
                      Keep
                    </button>
                    <button
                      type="button"
                      className="danger"
                      autoFocus
                      disabled={busy}
                      onClick={async () => {
                        await send("DELETE", variable.name, `${variable.name} deleted.`);
                        setDeleting(null);
                      }}
                    >
                      Delete {variable.name}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-label={`Replace the value of ${variable.name}`}
                      onClick={() => {
                        setName(variable.name);
                        setValue("");
                        valueField.current?.focus();
                      }}
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${variable.name}`}
                      onClick={() => setDeleting(variable.name)}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="new" onSubmit={save}>
        <div>
          <label htmlFor="variable-name">Name</label>
          <input
            id="variable-name"
            value={name}
            onChange={(event) => setName(event.target.value.trim())}
            required
            pattern="[A-Za-z_][A-Za-z0-9_]{0,127}"
            title="Letters, digits and underscores, not starting with a digit"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>
        <div>
          <label htmlFor="variable-value">{replaces ? "New value" : "Value"}</label>
          <textarea
            id="variable-value"
            ref={valueField}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            required
            rows={1}
            maxLength={32768}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : replaces ? "Replace value" : "Save variable"}
        </button>
      </form>
      {PUBLIC_PREFIX.test(name) && (
        <p className="hint">
          <b>{name}</b> will most likely end up in public files. Only use it for values that everyone may
          see, such as the address of an API.
        </p>
      )}
      {value !== "" && value.length < 8 && (
        <p className="hint">Values shorter than 8 characters are not hidden if the build prints them to its log.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <p role="status">{message}</p>
    </section>
  );
}
