"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { signOut } from "../actions";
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

export function Header({ login, signedOut }: { login: string | null; signedOut: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const shortcuts = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDialogElement>(null);

  useShortcuts((key) => {
    if (path === "/login") return false;
    if (key === "?") shortcuts.current?.showModal();
    else if (key === "n") router.push("/new");
    else if (key === "p") router.push("/");
    else if (key === "ArrowDown") return moveInList(1);
    else if (key === "ArrowUp") return moveInList(-1);
    else return false;
    return true;
  });

  // The first screen has a clear view up to the edge. Everything after it passes under a solid menu bar.
  useEffect(() => {
    const update = () => document.documentElement.toggleAttribute("data-top", window.scrollY < 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  // src/instrumentation-client.ts sets this when somebody opens another page. Now it is here.
  useEffect(() => document.documentElement.removeAttribute("data-going"), [path]);

  const links = [
    ["/", "Projects"],
    ["/new", "New project"],
  ] as const;
  const leave = login && (
    <form action={signOut}>
      <button type="submit" title={`Signed in as ${login}`}>
        Sign out
      </button>
    </form>
  );

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="bar">
        <Link href="/" className="brand">
          DROPSLOP
        </Link>
        {!(signedOut && path === "/login") && (
          <>
            <nav aria-label="Main">
              {links.map(([href, label]) => (
                <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
                  {label}
                </Link>
              ))}
              <button type="button" onClick={() => shortcuts.current?.showModal()}>
                Shortcuts
              </button>
              {leave}
            </nav>
            <button type="button" className="open" aria-haspopup="dialog" onClick={() => menu.current?.showModal()}>
              Menu
            </button>
          </>
        )}
      </header>
      {/* Not in the header, which is blended with what is behind it. The logo keeps its colors. */}
      <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
        <path d="M0 0h32v32H0z" fill="#171614" />
        <path d="M5 9h7v14H5z" fill="#5c5445" />
        <path d="M14 9h13v14H14z" fill="#f2a93b" />
      </svg>

      <dialog ref={menu} className="menu dark" aria-label="Menu">
        <form method="dialog">
          <button type="submit" className="plain">
            Close
          </button>
        </form>
        <nav aria-label="Menu">
          {links.map(([href, label], index) => (
            <Link
              key={href}
              href={href}
              aria-current={path === href ? "page" : undefined}
              onClick={() => menu.current?.close()}
            >
              <span>{String(index + 1).padStart(2, "0")}</span>
              {label}
            </Link>
          ))}
        </nav>
        {leave}
      </dialog>

      <dialog ref={shortcuts} className="light" aria-labelledby="shortcuts-title">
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
          <button type="submit" className="button">
            Close
          </button>
        </form>
      </dialog>
    </>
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
