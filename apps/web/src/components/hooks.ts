"use client";

import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Calls back on every frame, or once a second with reduced motion, with the milliseconds passed. */
export function useTicker(active: boolean, onTick: (elapsed: number) => void) {
  const reduced = useReducedMotion();
  const tick = useEffectEvent(onTick);
  useEffect(() => {
    if (!active) return;
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      tick(now - last);
      last = now;
    };
    if (reduced) {
      const timer = setInterval(step, 1000);
      return () => clearInterval(timer);
    }
    let frame = requestAnimationFrame(function loop() {
      step();
      frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, reduced]);
}

/** The current time while `active`. Null on the server and before the first tick. */
export function useNow(active: boolean): number | null {
  const [now, setNow] = useState<number | null>(null);
  useTicker(active, () => setNow(Date.now()));
  return now;
}

/** Single-key shortcuts. They do nothing while typing, in a dialog, or together with Ctrl, Alt or Cmd. */
export function useShortcuts(handle: (key: string) => boolean) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target.closest("input:not([type=range]), select, textarea, dialog, [contenteditable]")) return;
    if (handle(event.key)) event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
