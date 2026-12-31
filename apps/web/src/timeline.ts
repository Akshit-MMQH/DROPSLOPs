// Turns recorded stage times into something to draw. All durations are in seconds. Times that were
// not recorded stay null: nothing here guesses.
import type { StageTimings } from "@dropslop/db";

export const STAGES = ["clone", "install", "build", "upload", "activate"] as const;
export type Stage = (typeof STAGES)[number];

export const LABELS: Record<Stage, string> = {
  clone: "Clone",
  install: "Install",
  build: "Build",
  upload: "Upload",
  activate: "Live",
};

export interface Segment {
  stage: Stage;
  /** Seconds since the first stage started. */
  start: number;
  /** Null while running, or if the worker crashed before it could record the end. */
  end: number | null;
}

export interface Trace {
  /** When the first stage started, in milliseconds since 1970. */
  origin: number;
  segments: Segment[];
  /** Null until the last stage has ended. */
  total: number | null;
}

export const isActive = (status: string) =>
  status === "queued" || status === "building" || status === "deploying";

/** Returns null if no stage has started yet. */
export function readTrace(timings: StageTimings): Trace | null {
  const recorded = STAGES.flatMap((stage) => {
    const timing = timings[stage];
    return timing ? [{ stage, ...timing }] : [];
  });
  const first = recorded[0];
  if (!first) return null;
  const origin = Date.parse(first.startedAt);
  const seconds = (time: string) => (Date.parse(time) - origin) / 1000;
  const segments = recorded.map(({ stage, startedAt, finishedAt }) => ({
    stage,
    start: seconds(startedAt),
    end: finishedAt ? seconds(finishedAt) : null,
  }));
  return { origin, segments, total: segments.at(-1)?.end ?? null };
}

export function durationOf(trace: Trace | null, stage: Stage): number | null {
  const segment = trace?.segments.find((s) => s.stage === stage);
  return segment && segment.end !== null ? segment.end - segment.start : null;
}

/** How far a deployment got, in seconds. Null if no stage has started. */
export function extentOf({ stageTimings, status }: { stageTimings: StageTimings; status: string }, now: number) {
  const trace = readTrace(stageTimings);
  if (!trace) return null;
  if (isActive(status)) return Math.max(0, (now - trace.origin) / 1000);
  return trace.total ?? trace.segments.at(-1)?.start ?? 0;
}

/** The part of a trace that had happened at a given time. */
export function visibleSegments(trace: Trace, at: number): { stage: Stage; start: number; end: number }[] {
  return trace.segments
    .filter((segment) => segment.start <= at)
    .map(({ stage, start, end }) => ({ stage, start, end: Math.min(end ?? at, at) }));
}

export function stageAt(trace: Trace, at: number): Stage | null {
  return trace.segments.findLast((segment) => segment.start <= at)?.stage ?? null;
}

/** Changes smaller than this are noise. */
const NOTABLE = 0.1;

export type Change = "slower" | "faster" | "same";
export const classify = (seconds: number): Change =>
  Math.abs(seconds) < NOTABLE ? "same" : seconds > 0 ? "slower" : "faster";

/**
 * Compares only the stages that both deployments recorded, so a stage that one of them skipped does
 * not count as a difference. Returns null if there is none.
 */
export function compare(current: Trace | null, previous: Trace | null) {
  const changes = STAGES.flatMap((stage) => {
    const now = durationOf(current, stage);
    const before = durationOf(previous, stage);
    return now === null || before === null ? [] : [{ stage, seconds: now - before }];
  });
  if (changes.length === 0) return null;
  const slowest = changes.reduce((a, b) => (b.seconds > a.seconds ? b : a));
  return {
    seconds: changes.reduce((sum, change) => sum + change.seconds, 0),
    slowest: classify(slowest.seconds) === "slower" ? slowest : null,
  };
}

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

/** Round times for a ruler that ends at `domain`, at most `count` of them. */
export function ticks(domain: number, count: number): number[] {
  const step = STEPS.find((s) => domain / s <= count) ?? 1200;
  // Leaves out a mark at the very end, where its label would be cut off.
  return Array.from({ length: Math.floor((domain * 0.98) / step) }, (_, index) => (index + 1) * step);
}

/** For example "52ms", "7.3s" or "2m 05s". */
export function formatDuration(seconds: number): string {
  const value = Math.abs(seconds);
  if (value < 0.95) return `${Math.round(value * 1000)}ms`;
  if (value < 59.95) return `${value.toFixed(1)}s`;
  const whole = Math.round(value);
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}

/** For something that is still counting: "7s" or "2m 05s". */
export function formatClock(seconds: number): string {
  const whole = Math.floor(seconds);
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}

export function formatChange(seconds: number): string {
  const change = classify(seconds);
  if (change === "same") return "Same";
  return `${change === "slower" ? "+" : "−"}${formatDuration(seconds)} ${change}`;
}
