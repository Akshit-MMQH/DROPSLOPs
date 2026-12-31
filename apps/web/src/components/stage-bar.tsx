import type { Trace } from "../timeline";

/** The stages of a build from left to right. Bars with the same `scale` can be compared by eye. */
export function StageBar({
  trace,
  end = trace.total ?? trace.segments.at(-1)?.start ?? 0,
  scale = end,
  state = "",
}: {
  trace: Trace;
  /** How many seconds have passed. */
  end?: number;
  /** How many seconds fit into the whole width. */
  scale?: number;
  /** Of the last stage. */
  state?: "" | "running" | "failed";
}) {
  return (
    <span className="stagebar" aria-hidden="true">
      {trace.segments.map(({ stage, start, end: until }, index) => (
        <i
          key={stage}
          className={index === trace.segments.length - 1 ? `${stage} ${state}` : stage}
          style={{ left: `${(start / scale) * 100}%`, width: `${(((until ?? end) - start) / scale) * 100}%` }}
        />
      ))}
    </span>
  );
}
