"use client";

import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { CacheReport } from "@dropslop/db";
import {
  classify,
  durationOf,
  formatChange,
  formatDuration,
  LABELS,
  type Stage,
  STAGES,
  stageAt,
  ticks,
  type Trace,
  visibleSegments,
} from "../timeline";

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

/** `at` is the moment being shown, in seconds since the first stage started: the present for a running
 * build, the playhead in a replay, or the end. */
interface Moment {
  trace: Trace | null;
  previous: Trace | null;
  cache: CacheReport | null;
  at: number;
  active: boolean;
  failed: boolean;
  replaying: boolean;
  selected: Stage | null;
  onSelect: (stage: Stage) => void;
}

const currentStage = ({ trace, at, active, replaying }: Moment) =>
  trace && (active || replaying) ? stageAt(trace, at) : null;

/** Two deployments on one ruler. `onScrub` is absent while there is nothing to replay. */
export function Timeline({ onScrub, ...moment }: Moment & { onScrub?: (at: number) => void }) {
  const { trace, previous, cache, at, active, failed, replaying, selected, onSelect } = moment;
  const [ruler, width] = useWidth();

  const total = trace?.total ?? at;
  const install = trace?.segments.find((segment) => segment.stage === "install");
  const uncached =
    cache?.status === "hit" && cache.savedMs > 0 && install && install.end !== null
      ? { start: install.start, elapsed: install.end - install.start, seconds: cache.coldInstallMs / 1000 }
      : null;
  // The scale is only as long as it has to be, and stretches smoothly once a build outgrows it.
  const withoutCache = uncached ? uncached.start + uncached.seconds : 0;
  const domain = Math.max(Math.max(replaying || !active ? total : at, previous?.total ?? 0, withoutCache) * 1.04, 5);
  const segments = trace ? visibleSegments(trace, at) : [];
  // In a replay, the previous deployment runs along from the same starting line.
  const ghost = previous ? visibleSegments(previous, replaying ? at : Number.POSITIVE_INFINITY) : [];
  const current = currentStage(moment);
  const last = trace?.segments.at(-1);

  return (
    <div className="timeline" role="group" aria-label="Deployment timeline">
      <div className="scope">
        <div className="seconds" ref={ruler} aria-hidden="true">
          {ticks(domain, width < 500 ? 5 : 10).map((time) => (
            <span key={time} style={{ left: percent(time, domain) }}>
              {time < 60 ? `${time}s` : `${Math.floor(time / 60)}m${time % 60 ? ` ${time % 60}s` : ""}`}
            </span>
          ))}
        </div>

        {/* The buttons below do the same for the keyboard and screen readers, at a size that can be hit. */}
        <div className="track" aria-hidden="true">
          {segments.map(({ stage, start, end }) => {
            const isLast = stage === last?.stage;
            const unrecorded = isLast && !active && last.end === null;
            const state = [
              "segment",
              stage,
              stage === current && "running",
              stage === selected && "selected",
              isLast && failed && !replaying && "failed",
              unrecorded && "unrecorded",
            ];
            return (
              <button
                key={stage}
                type="button"
                tabIndex={-1}
                className={state.filter(Boolean).join(" ")}
                style={{ left: percent(start, domain), width: percent(end - start, domain) }}
                title={unrecorded ? LABELS[stage] : `${LABELS[stage]} ${formatDuration(end - start)}`}
                onClick={() => onSelect(stage)}
              >
                <span className="label">
                  <b>{LABELS[stage]}</b>
                  {!unrecorded && <span>{(end - start).toFixed(1)}s</span>}
                </span>
              </button>
            );
          })}
          {!trace && <p className="track-note">Waiting for the build worker. It builds one deployment at a time.</p>}
        </div>

        {uncached && uncached.start + uncached.elapsed <= at && (
          <div className="track uncached" aria-hidden="true">
            <span
              className="segment"
              style={{
                left: percent(uncached.start, domain),
                width: percent(uncached.seconds, domain),
              }}
            >
              <span className="label">Install without cache {formatDuration(uncached.seconds)}</span>
            </span>
          </div>
        )}

        {previous && (
          <div className="track ghost" aria-hidden="true">
            {ghost
              .filter(({ end }) => Number.isFinite(end))
              .map(({ stage, start, end }) => (
                <span
                  key={stage}
                  className="segment"
                  style={{ left: percent(start, domain), width: percent(end - start, domain) }}
                >
                  <span className="label">{LABELS[stage]}</span>
                </span>
              ))}
          </div>
        )}

        {trace && (active || replaying) && (
          <div className="playhead" aria-hidden="true" style={{ left: percent(at, domain) }} />
        )}
        {trace && onScrub && (
          <input
            type="range"
            className="scrubber"
            aria-label="Replay position"
            aria-valuetext={`${at.toFixed(1)} seconds, ${LABELS[stageAt(trace, at) ?? "clone"]}`}
            min={0}
            max={total}
            step={0.1}
            value={at}
            style={{ "--extent": percent(total, domain) } as CSSProperties}
            onChange={(event) => onScrub(Number(event.target.value))}
          />
        )}
      </div>
    </div>
  );
}

/** The five stages as tabs. Each one leads to its part of the log. */
export function Readouts(moment: Moment) {
  const { trace, previous, cache, at, active, failed, selected, onSelect } = moment;
  const current = currentStage(moment);
  function moveFocus(event: KeyboardEvent<HTMLElement>) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const next = buttons[buttons.indexOf(document.activeElement as HTMLElement) + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <ol className="readouts" onKeyDown={moveFocus}>
      {STAGES.map((stage, index) => {
        const segment = trace?.segments.find((s) => s.stage === stage);
        const duration = durationOf(trace, stage);
        const before = durationOf(previous, stage);
        // A stage that failed did not finish its work, so its time says nothing about speed.
        const broken = failed && stage === trace?.segments.at(-1)?.stage;
        const change = duration !== null && before !== null && !broken ? duration - before : null;
        let value: string;
        if (segment && active && segment.end === null) value = `${Math.max(0, at - segment.start).toFixed(1)}s`;
        else if (duration !== null) value = formatDuration(duration);
        else if (segment) value = "Not recorded";
        else if (active) value = "Waiting";
        // Every successful deployment goes live, but this was not always timed.
        else value = stage === "activate" && !failed ? "Not recorded" : "Not run";
        return (
          <li key={stage}>
            <button
              type="button"
              className="cut"
              disabled={!segment}
              aria-pressed={selected === stage}
              data-current={current === stage || undefined}
              onClick={() => onSelect(stage)}
            >
              <span className="name">
                <span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span> {LABELS[stage]}
              </span>
              <span className={/^\d/.test(value) ? "value" : "value none"}>{value}</span>
              {change !== null && <span className={`change ${classify(change)}`}>{formatChange(change)}</span>}
              {stage === "install" && segment && cache && <span className="cache">{describeCache(cache)}</span>}
              {change === null && before !== null && <span className="change">was {formatDuration(before)}</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function describeCache(cache: CacheReport): string {
  if (cache.status === "miss") return "Cache miss";
  if (cache.status === "off") return "Not cached: no lockfile";
  return cache.savedMs > 0 ? `Cache hit, saved ${formatDuration(cache.savedMs / 1000)}` : "Cache hit, no time saved";
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 1000));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
