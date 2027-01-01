"use client";

import Lenis from "lenis";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "./hooks";

/** A pause of this many milliseconds ends a turn of the wheel. */
const TURN_MS = 200;
/** The least that a click of a mouse wheel reports. The first step on a touchpad is a lot smaller. */
const CLICK = 100;

/**
 * The page glides to where the mouse wheel sends it, instead of jumping with every click of the wheel. Touch and
 * touchpads already move it in small steps, so they scroll as always, and so do logs and long fields.
 */
export function SmoothScroll() {
  const path = usePathname();
  const still = useReducedMotion();
  const glide = useRef<Lenis>(null);

  useEffect(() => {
    if (still) return;
    let last = Number.NEGATIVE_INFINITY;
    let isMouse = false;
    const lenis = new Lenis({
      autoRaf: true,
      lerp: 0.12,
      allowNestedScroll: true,
      // Asks for the height of the page when the wheel turns, instead of a while after it has changed.
      naiveDimensions: true,
      autoResize: false,
      virtualScroll({ event }) {
        if (!(event instanceof WheelEvent)) return true;
        if (event.timeStamp - last > TURN_MS) isMouse = event.deltaMode !== 0 || Math.abs((event as Notched).wheelDeltaY) >= CLICK;
        last = event.timeStamp;
        return isMouse && event.cancelable;
      },
    });
    glide.current = lenis;
    // Whatever somebody does next has the page to itself.
    const stop = () => {
      if (lenis.isScrolling === "smooth") lenis.reset();
    };
    const signs = ["keydown", "pointerdown", "popstate"] as const;
    for (const sign of signs) window.addEventListener(sign, stop, { passive: true });
    return () => {
      for (const sign of signs) window.removeEventListener(sign, stop);
      lenis.destroy();
      glide.current = null;
    };
  }, [still]);

  // Another page starts at its top, even if this one was still moving.
  useLayoutEffect(() => glide.current?.reset(), [path]);
  return null;
}

/** In every browser, but not in the standard. */
interface Notched extends WheelEvent {
  wheelDeltaY: number;
}
