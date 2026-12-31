"use client";

import type { ReactNode } from "react";

let added: HTMLElement[] = [];
let observer: IntersectionObserver | undefined;

/**
 * A ref for everything that arrives while you scroll. Without JavaScript, with reduced motion, and for what is
 * already on the screen, nothing is ever hidden: only this function sets the attribute that hides it.
 */
export function reveal(element: HTMLElement | null) {
  if (!element) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // All of them together, before the page is drawn. One by one, the browser would lay out the page again for each.
  if (added.push(element) === 1) queueMicrotask(hideBelow);
  return () => observer?.unobserve(element);
}

function hideBelow() {
  const below = added.filter((element) => element.getBoundingClientRect().top >= window.innerHeight);
  added = [];
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        // Also what a jump to the end of the page has skipped.
        if (!isIntersecting && boundingClientRect.top > 0) continue;
        delete (target as HTMLElement).dataset.waiting;
        observer?.unobserve(target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  for (const element of below) {
    element.dataset.waiting = "";
    observer.observe(element);
  }
}

/** Text that comes into focus. */
export function Sharpen({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div ref={reveal} className={`sharpen ${className}`}>
      {children}
    </div>
  );
}
