"use client";

import { useState } from "react";

const QUESTIONS = [
  [
    "What can I deploy?",
    "Static sites from public GitHub repositories. Vite, React and plain HTML work without any setup. There is no server code, and there are no functions or databases.",
  ],
  [
    "Does a push deploy by itself?",
    "Not yet. After a push, open the project and press “Deploy latest commit”.",
  ],
  [
    "Who can see my sites?",
    "Everyone who has the address and can reach this machine. That includes older versions, and everything a build writes into its files.",
  ],
  [
    "Where do my variables go?",
    "Into the build, and nowhere else by themselves. They are stored encrypted, hidden in logs and never shown again, not even to you. But whatever your code puts into the site is public, such as every VITE_ variable it uses.",
  ],
  ["What if the machine is off?", "Then the dashboard and all sites are off too. That is what one machine means."],
  [
    "Can a site have its own domain?",
    "Not a single one. All sites share one domain, and each of them gets its own name on it.",
  ],
] as const;

/**
 * Questions hang loose and crooked. An answer sets them straight, and they stay that way. The cells around the
 * cards keep their place and size, so nothing slips away from the pointer.
 */
export function Questions() {
  const [open, setOpen] = useState<number | null>(null);
  const [answered, setAnswered] = useState<readonly number[]>([]);
  function answer(index: number) {
    setOpen(index);
    if (!answered.includes(index)) setAnswered([...answered, index]);
  }
  return (
    <ol className="questions">
      {QUESTIONS.map(([question, text], index) => (
        <li
          key={question}
          data-open={index === open || undefined}
          data-answered={answered.includes(index) || undefined}
          onPointerEnter={({ pointerType }) => pointerType === "mouse" && answer(index)}
          onPointerLeave={({ pointerType }) => pointerType === "mouse" && setOpen(null)}
        >
          <div className="card cut">
            <h3>
              <button
                type="button"
                aria-expanded={index === open}
                aria-controls={`answer-${index + 1}`}
                onFocus={({ target }) => target.matches(":focus-visible") && answer(index)}
                onClick={(event) => {
                  // A mouse has already opened it.
                  const { pointerType } = event.nativeEvent as PointerEvent;
                  if (pointerType === "mouse") return;
                  if (index === open) setOpen(null);
                  else answer(index);
                }}
              >
                <span>{String(index + 1).padStart(2, "0")}</span>
                <b>{question}</b>
              </button>
            </h3>
            <p id={`answer-${index + 1}`}>{text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
