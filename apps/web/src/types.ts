import type * as views from "@dropslop/api/views";
import type { DeploymentStatus } from "@dropslop/services";

/** What is left of a type after a trip through JSON. */
type Json<T> = T extends Date ? string : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

export type DeploymentSummary = Json<views.DeploymentSummary>;
export type DeploymentDetail = Json<views.DeploymentDetail>;
export type ProjectListItem = Json<views.ProjectListItem>;
export type ProjectDetail = Json<views.ProjectDetail>;
export type WorkspaceSummary = Json<views.WorkspaceSummary>;
export type Usage = views.Usage;
export type StatusUpdate = Json<DeploymentStatus> & { now: string };
