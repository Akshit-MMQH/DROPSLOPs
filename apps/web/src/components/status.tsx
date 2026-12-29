import type { DeploymentSummary } from "../types";

export function describeStatus({ status, isLive }: Pick<DeploymentSummary, "status" | "isLive">): string {
  if (status === "ready") return isLive ? "Live" : "Ready";
  return { queued: "Queued", building: "Building", deploying: "Deploying", failed: "Failed", canceled: "Canceled" }[status];
}

export function Status({ deployment }: { deployment: Pick<DeploymentSummary, "status" | "isLive"> }) {
  const label = describeStatus(deployment);
  return <span className={`status ${label.toLowerCase()}`}>{label}</span>;
}
