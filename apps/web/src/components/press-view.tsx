"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import poster from "../images/press.webp";
import type { Anchor, Press } from "../press/engine";
import { layOut } from "../press/layout";
import type { Trace } from "../timeline";
import { useReducedMotion } from "./hooks";

/** How long the block of a finished build takes to come together, in seconds. It also has to land. */
const INTRO = 1.9;
/** On a screen that is touched, the block closes again this long after the finger has gone. */
const CLOSE_MS = 900;
/** Shown before anything was ever built: loose material. */
const NOTHING: Trace = {
  origin: 0,
  segments: [
    { stage: "clone", start: 0, end: 2 },
    { stage: "install", start: 2, end: 8 },
    { stage: "build", start: 8, end: 10 },
  ],
  total: 10,
};

/**
 * A build as a block of cubes, drawn behind the text of the section it is in. It stands where the style sheet
 * puts `.stand`. Everything it shows is also there as text, so it is hidden from screen readers.
 */
export function PressView({
  trace,
  at,
  motion,
  speed = 1,
  live,
  failed = false,
  expected = 0,
  round = 0,
  onDraw,
  onLayer,
}: {
  /** Null if nothing was built yet. */
  trace: Trace | null;
  /** Seconds into the build. */
  at: number;
  /** "running" follows `at`, "held" freezes what is in the air, and "resting" lets everything land. */
  motion: "running" | "held" | "resting";
  /** Seconds of the build that pass in one real second. */
  speed?: number;
  live: boolean;
  failed?: boolean;
  /** How long the build will probably take, for a running one. */
  expected?: number;
  /** Another number starts from the beginning again. */
  round?: number;
  /** Called with a point at the edge of every layer, after each picture. */
  onDraw?: (anchors: Anchor[]) => void;
  /** Called when the pointer moves over another layer. */
  onLayer?: (layer: number | null, x: number, y: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stand = useRef<HTMLDivElement>(null);
  const press = useRef<Press>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const still = useReducedMotion();
  const drawn = useEffectEvent((anchors: Anchor[]) => onDraw?.(anchors));
  const hovered = useEffectEvent((layer: number | null, x: number, y: number) => onLayer?.(layer, x, y));

  const shown = trace ?? NOTHING;
  // A finished block has all its cubes from the start, and the clock decides which of them have arrived.
  const growing = motion === "running" && shown.total === null;
  const until = growing ? at : (shown.total ?? at);
  const unit = useRef(1);
  const step = growing ? Math.floor((until * 1000) / unit.current) : until;
  // `step` instead of `until`, which changes with every picture.
  const block = useMemo(() => layOut(shown, until, expected), [shown, step, expected]);
  unit.current = block.unit;

  // Start and stop
  useEffect(() => {
    // Kept here, because the refs are already empty when the page goes away and the browser still reports a new size.
    const surface = canvas.current;
    const spot = stand.current;
    const area = root.current?.parentElement;
    if (!surface || !spot || !area) return;
    let gone = false;
    let closing: ReturnType<typeof setTimeout> | undefined;
    let layer: number | null = null;
    const stop: (() => void)[] = [];

    // First the letters, then the block. Starting the engine can stop the page for a moment, and would freeze them.
    const letters = area.querySelector(".headline")?.getAnimations({ subtree: true }) ?? [];
    void Promise.all([import("../press/engine"), Promise.allSettled(letters.map(({ finished }) => finished))])
      .then(([{ createPress }]) => {
        if (gone) return null;
        return createPress(surface, { onDraw: drawn, onFail: () => setState("failed"), still });
      })
      .then((engine) => {
        if (gone || !engine) return engine?.destroy();
        press.current = engine;
        stop.push(() => engine.destroy());

        const measure = () => {
          const whole = surface.getBoundingClientRect();
          const place = spot.getBoundingClientRect();
          if (!whole.width || !place.width) return;
          engine.resize();
          engine.setFrame({
            x: (place.left + place.width / 2 - whole.left) / whole.width,
            floor: (place.bottom - whole.top) / whole.height,
            height: place.height / whole.height,
            width: place.width / whole.width,
          });
        };
        const observer = new ResizeObserver(measure);
        observer.observe(surface);
        observer.observe(spot);
        stop.push(() => observer.disconnect());

        const point = (event: PointerEvent) => {
          clearTimeout(closing);
          const whole = surface.getBoundingClientRect();
          const x = event.clientX - whole.left;
          const y = event.clientY - whole.top;
          layer = engine.point(x, y);
          hovered(layer, x, y);
        };
        const leave = () => {
          engine.leave();
          if (layer !== null) hovered((layer = null), 0, 0);
        };
        const release = (event: PointerEvent) => {
          if (event.pointerType !== "mouse") closing = setTimeout(leave, CLOSE_MS);
        };
        const lost = (event: Event) => {
          event.preventDefault();
          setState("failed");
        };
        area.addEventListener("pointermove", point);
        area.addEventListener("pointerdown", point);
        area.addEventListener("pointerleave", leave);
        area.addEventListener("pointerup", release);
        area.addEventListener("pointercancel", release);
        surface.addEventListener("webglcontextlost", lost);
        stop.push(() => {
          area.removeEventListener("pointermove", point);
          area.removeEventListener("pointerdown", point);
          area.removeEventListener("pointerleave", leave);
          area.removeEventListener("pointerup", release);
          area.removeEventListener("pointercancel", release);
          surface.removeEventListener("webglcontextlost", lost);
        });
        setState("ready");
      })
      .catch(() => setState("failed"));

    return () => {
      gone = true;
      clearTimeout(closing);
      for (const end of stop) end();
      press.current = null;
    };
  }, [still]);

  useEffect(() => {
    if (state !== "ready") return;
    press.current?.setBlock(block, { live, loose: trace === null, failed });
  }, [state, block, live, trace, failed]);

  // The clock. It runs on after the end, until the last cube has landed.
  const clock = useRef({ at: 0, speed: 1, round });
  const isEmpty = trace === null;
  useEffect(() => {
    if (state !== "ready") return;
    if (clock.current.round !== round) clock.current = { at: 0, speed: 1, round };
    const set = (now: number, pace: number, hasLanded = false) => {
      clock.current = { at: now, speed: pace, round };
      press.current?.setClock(now, pace);
      root.current?.toggleAttribute("data-landed", hasLanded && !isEmpty);
    };
    if (motion !== "resting") return set(at, still ? 1e-3 : speed);

    const landing = 1; // A little more than the fall itself
    const from = clock.current;
    const isFirst = from.at === 0;
    const pace = isFirst ? Math.max(at, 0.1) / INTRO : from.speed;
    const end = at + pace * landing;
    if (still || from.at >= end) return set(end, pace, true);
    const start = performance.now();
    let request = requestAnimationFrame(function tick() {
      const now = from.at + ((performance.now() - start) / 1000) * pace;
      set(Math.min(now, end), pace, now >= end);
      if (now < end) request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, [state, motion, at, speed, still, round, isEmpty]);

  // For browsers that cannot draw it. A failed build has no finished block to show.
  const picture = trace !== null && !failed && <img src={poster.src} alt="" className={live ? undefined : "not-live"} />;
  return (
    <div ref={root} className="press" aria-hidden="true" data-state={state}>
      {/* A new one for every engine, because the old one takes its context along. */}
      <canvas key={String(still)} ref={canvas} />
      <div ref={stand} className="stand">
        {state === "failed" ? picture : <noscript>{picture}</noscript>}
      </div>
    </div>
  );
}
