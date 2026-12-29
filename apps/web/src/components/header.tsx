"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useRef } from "react";
import { useShortcuts } from "./hooks";

const SHORTCUTS = [
  ["P", "Projects"],
  ["N", "New project"],
  ["↑ ↓", "Move through a list"],
  ["1 to 5", "Jump to the logs of a stage"],
  ["← →", "Move between stages"],
  ["R", "Replay a finished deployment, or pause"],
  ["Esc", "Leave the replay"],
  ["?", "Show this list"],
];

export function Header() {
  const router = useRouter();
  const path = usePathname();
  const dialog = useRef<HTMLDialogElement>(null);

  useShortcuts((key) => {
    if (key === "?") dialog.current?.showModal();
    else if (key === "n") router.push("/new");
    else if (key === "p") router.push("/");
    else if (key === "ArrowDown" || key === "ArrowUp") return moveInList(key === "ArrowDown" ? 1 : -1);
    else return false;
    return true;
  });

  return (
    <header className="topbar">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Link href="/" className="brand">
        DROPSLOP
      </Link>
      <nav aria-label="Main">
        <Link href="/" aria-current={path === "/" ? "page" : undefined}>
          Projects
        </Link>
        <Link href="/new" aria-current={path === "/new" ? "page" : undefined}>
          New project
        </Link>
        <button type="button" className="plain keys" onClick={() => dialog.current?.showModal()}>
          Shortcuts
        </button>
      </nav>
      <dialog ref={dialog} aria-labelledby="shortcuts-title">
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <dl>
          {SHORTCUTS.map(([key, action]) => (
            <div key={key}>
              <dt>
                <kbd>{key}</kbd>
              </dt>
              <dd>{action}</dd>
            </div>
          ))}
        </dl>
        <form method="dialog">
          <button type="submit">Close</button>
        </form>
      </dialog>
    </header>
  );
}

/** Only takes over the arrow keys once a row has focus, so they still scroll the page otherwise. */
function moveInList(step: number): boolean {
  const rows = [...document.querySelectorAll<HTMLElement>("a[data-row]")];
  const current = rows.indexOf(document.activeElement as HTMLElement);
  if (current === -1) return false;
  rows[current + step]?.focus();
  return true;
}
