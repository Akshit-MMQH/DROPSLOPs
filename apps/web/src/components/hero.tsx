"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Anchor } from "../press/engine";
import { describeUnit, layOut } from "../press/layout";
import { durationOf, formatClock, formatDuration, isActive, LABELS, readTrace, STAGES } from "../timeline";
import type { DeploymentSummary } from "../types";
import { DeployForm } from "./deploy-form";
import { Headline } from "./headline";
import { useNow, useShortcuts } from "./hooks";
import { PressView } from "./press-view";
import { Sharpen } from "./reveal";
import { Stamp } from "./stamp";

export interface Build {
  name: string;
  deployment: DeploymentSummary;
}

/** What goes in, what comes out, and between the two lines the latest build as a block. */
export function Hero({ build, now }: { build: Build | null; now: number }) {
  const router = useRouter();
  const section = useRef<HTMLElement>(null);
  const caption = useRef<HTMLParagraphElement>(null);
  const [layer, setLayer] = useState<number | null>(null);
  const [isOver, setIsOver] = useState(false);
  const [round, setRound] = useState(0);

  const active = build !== null && isActive(build.deployment.status);
  const present = usePresent(now, active);
  const timings = build?.deployment.stageTimings;
  const trace = useMemo(() => (timings ? readTrace(timings) : null), [timings]);
  const last = trace?.segments.at(-1);
  const at = trace ? (active ? Math.max(last!.start, (present - trace.origin) / 1000) : (trace.total ?? last!.start)) : 0;
  // Only for the numbers, which do not have to change with every picture.
  const settled = active ? Math.floor(at) : at;
  const block = useMemo(() => trace && layOut(trace, settled), [trace, settled]);
  const strata = useStrata();

  useShortcuts((key) => {
    if (key !== "r" || !trace || active) return false;
    setRound(round + 1);
    return true;
  });

  /** A link from another tab or window can be dropped anywhere on the first screen. */
  const drop = {
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.some((type) => type === "text/uri-list" || type === "text/plain")) return;
      event.preventDefault();
      setIsOver(true);
    },
    onDragLeave(event: DragEvent) {
      if (!section.current?.contains(event.relatedTarget as Node | null)) setIsOver(false);
    },
    onDrop(event: DragEvent) {
      setIsOver(false);
      const text = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain");
      const address = text.split(/\s+/).find((part) => part.startsWith("https://"));
      const field = section.current?.querySelector<HTMLInputElement>("#repoUrl");
      if (!address || !field) return;
      event.preventDefault();
      field.value = address;
      field.focus();
    },
  };

  const pointed = layer === null ? null : block?.layers[layer];
  return (
    <section ref={section} id="deploy" className={isOver ? "part dark hero over" : "part dark hero"} {...drop}>
      <PressView
        trace={trace}
        at={at}
        motion={active ? "running" : "resting"}
        live={build?.deployment.isLive ?? false}
        round={round}
        onDraw={strata.connect}
        onLayer={(next, x, y) => {
          setLayer(next);
          if (caption.current) caption.current.style.translate = `${x}px ${y}px`;
        }}
      />
      {/* Behind the block, so that every wire ends at its edge */}
      {trace && block && (
        <svg ref={strata.wires} className="wires" aria-hidden="true">
          {block.layers.map(({ stage }) => (
            <polyline key={stage} data-stage={stage} data-on={pointed?.stage === stage || undefined} />
          ))}
        </svg>
      )}
      <div className="layout">
        <Headline as="h1" lines={[["Drop a", "*repo*"], ["Get a", "*live site.*"]]} liveStop front />
        <div className="intake">
          <Sharpen>
            <p className="text">
              Paste the address of a public GitHub repository. DROPSLOP builds it in a{" "}
              <span className="whole">locked-down</span> container and gives it a live address.
            </p>
          </Sharpen>
          <DeployForm compact onStarted={({ id }) => router.push(`/deployments/${id}`)} />
        </div>

        {build && trace && block && (
          <div className="strata">
            <h2 className="label">
              {active ? "Building now" : "Your last build"}
              <Link href={`/deployments/${build.deployment.id}`}>{build.name}</Link>
            </h2>
            <ol ref={strata.list} reversed>
              {STAGES.toReversed().map((stage) => {
                const segment = trace.segments.find((s) => s.stage === stage);
                const duration = durationOf(trace, stage);
                let value = "Not recorded";
                if (duration !== null) value = formatDuration(duration);
                else if (active) value = segment ? formatClock(Math.max(0, at - segment.start)) : "Waiting";
                return (
                  <li key={stage} data-stage={stage} data-on={pointed?.stage === stage || undefined}>
                    <span>{LABELS[stage]}</span>
                    <span>{value}</span>
                  </li>
                );
              })}
            </ol>
            <p className="scale">
              <span>
                <Stamp commit={build.deployment.commitSha} /> {build.deployment.commitSha.slice(0, 7)}
              </span>
              <span>1 cube = {describeUnit(block.unit)}</span>
            </p>
            {!active && (
              <button type="button" className="plain" onClick={() => setRound(round + 1)}>
                Build it again <span className="sr-only">in the picture</span>
              </button>
            )}
          </div>
        )}
      </div>
      <p ref={caption} className="caption" aria-hidden="true" hidden={!pointed}>
        {pointed && (
          <>
            <b>{LABELS[pointed.stage]}</b>
            {pointed.cubes.toLocaleString("en")} {pointed.cubes === 1 ? "cube" : "cubes"}
          </>
        )}
      </p>
    </section>
  );
}

/** The time on the server, which goes on while something runs there. Clocks of visitors can be wrong. */
function usePresent(now: number, running: boolean): number {
  const offset = useRef(0);
  useEffect(() => {
    offset.current = now - Date.now();
  }, [now]);
  const local = useNow(running);
  return running && local !== null ? local + offset.current : now;
}

/** Connects every line of the list with its layer of the block. */
function useStrata() {
  const list = useRef<HTMLOListElement>(null);
  const wires = useRef<SVGSVGElement>(null);
  const ends = useRef(new Map<string, Anchor>());

  useEffect(() => {
    if (!list.current || !wires.current) return;
    const measure = () => {
      const origin = wires.current?.getBoundingClientRect();
      if (!origin) return;
      for (const row of list.current?.children ?? []) {
        const { right, bottom } = row.getBoundingClientRect();
        ends.current.set((row as HTMLElement).dataset.stage ?? "", { x: right - origin.left, y: bottom - origin.top - 0.5 });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wires.current);
    observer.observe(list.current);
    return () => observer.disconnect();
  }, []);

  const connect = useCallback((anchors: Anchor[]) => {
    // Wires change their height before they reach the block, and then run straight to their layer.
    const edge = Math.min(...anchors.map(({ x }) => x));
    wires.current?.querySelectorAll("polyline").forEach((wire, index) => {
      const from = ends.current.get(wire.dataset.stage ?? "");
      const to = anchors[index];
      if (!from || !to) return;
      const bend = Math.max(from.x + 8, edge - Math.max(28, Math.abs(to.y - from.y) * 0.5));
      wire.setAttribute("points", `${from.x},${from.y} ${bend},${from.y} ${edge},${to.y} ${to.x + 8},${to.y}`);
    });
  }, []);

  return { list, wires, connect };
}
