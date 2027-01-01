"use client";

import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface Part {
  id: string;
  label: string;
}

/** Only writes what has changed, because this runs for every picture while the page moves. */
function set(element: HTMLElement | null, name: string, value: string) {
  if (element && element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Where you are on the page: a ruler along the edge, and one segment for each section, which also lead there. */
export function Gauge({ parts }: { parts: Part[] }) {
  const root = useRef<HTMLElement>(null);
  const ruler = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState(0);

  // Until now, the browser has only laid out what is on the screen. From here on, every section needs its real height.
  useLayoutEffect(() => root.current?.setAttribute("data-ready", ""), []);

  useEffect(() => {
    let request = 0;
    let tops: number[] = [];
    let whole = 0;
    const update = () => {
      request = 0;
      const end = whole - window.innerHeight;
      const at = end > 0 ? Math.min(1, window.scrollY / end) : 0;
      // Moves from the top edge of the screen to the bottom edge, so that both ends of the page are reached.
      const line = window.scrollY + window.innerHeight * at;
      const reading = window.scrollY + window.innerHeight * 0.4;
      const element = root.current;
      if (!element) return;
      set(ruler.current, "--at", at.toFixed(4));
      set(ruler.current, "--percent", String(Math.round(at * 100)));
      element.querySelectorAll<HTMLElement>("li").forEach((segment, index) => {
        const from = tops[index] ?? 0;
        const to = tops[index + 1] ?? whole;
        set(segment, "--done", Math.min(1, Math.max(0, (line - from) / (to - from))).toFixed(3));
      });
      setCurrent(Math.max(0, tops.findLastIndex((top) => top <= reading)));
    };
    const schedule = () => {
      request ||= requestAnimationFrame(update);
    };
    const measure = () => {
      tops = parts.map(({ id }) => {
        const part = document.getElementById(id);
        return part ? part.getBoundingClientRect().top + window.scrollY : 0;
      });
      whole = document.documentElement.scrollHeight;
      schedule();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    window.addEventListener("scroll", schedule, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      cancelAnimationFrame(request);
    };
  }, [parts]);

  return (
    <>
      <nav ref={root} className="gauge" aria-label="Sections of this page">
        <p aria-hidden="true">
          {pad(current + 1)}/{pad(parts.length)} <span>{parts[current]?.label}</span>
        </p>
        <ol style={{ "--parts": parts.length } as CSSProperties}>
          {parts.map(({ id, label }, index) => (
            <li key={id}>
              <a href={`#${id}`} aria-current={index === current ? "location" : undefined} title={label}>
                <span className="sr-only">{label}</span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
      <i ref={ruler} className="ruler" aria-hidden="true" />
    </>
  );
}
