import { formatDuration, isActive, readTrace, type Trace } from "../timeline";
import type { DeploymentSummary } from "../types";

/** How far a deployment got, for choosing a scale that a whole list can share. */
export function extentOf(deployment: DeploymentSummary, now: number): number {
  const trace = readTrace(deployment.stageTimings);
  return trace ? endOf(trace, deployment, now) : 0;
}

function endOf(trace: Trace, { status }: DeploymentSummary, now: number): number {
  if (isActive(status)) return (now - trace.origin) / 1000;
  return trace.total ?? trace.segments.at(-1)?.start ?? 0;
}

/** A small timeline for lists. Rows with the same `scale` can be compared by eye. */
export function MiniTrack({ deployment, scale, now }: { deployment: DeploymentSummary; scale: number; now: number }) {
  const trace = readTrace(deployment.stageTimings);
  if (!trace) return <span className="mini-label">{deployment.status === "queued" ? "Waiting" : "No timing"}</span>;
  const end = endOf(trace, deployment, now);
  const active = isActive(deployment.status);
  return (
    <>
      <span className="mini" aria-hidden="true">
        {trace.segments.map((segment, index) => {
          const last = index === trace.segments.length - 1;
          const state = !last ? "" : active ? "running" : deployment.status === "failed" ? "failed" : "";
          return (
            <i
              key={segment.stage}
              className={`${segment.stage} ${state}`}
              style={{
                left: `${(segment.start / scale) * 100}%`,
                width: `${(((segment.end ?? end) - segment.start) / scale) * 100}%`,
              }}
            />
          );
        })}
      </span>
      <span className="mini-label">
        {active ? "Running" : trace.total === null ? "Interrupted" : formatDuration(trace.total)}
      </span>
    </>
  );
}
