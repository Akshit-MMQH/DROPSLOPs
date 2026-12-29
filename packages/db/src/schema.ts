import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const deploymentStatus = pgEnum("deployment_status", [
  "queued",
  "building",
  "deploying",
  "ready",
  "failed",
  "canceled",
]);

export const deploymentStage = pgEnum("deployment_stage", [
  "clone",
  "install",
  "build",
  "upload",
  "activate",
]);

export const logStream = pgEnum("log_stream", ["stdout", "stderr", "system"]);

export type DeploymentStage = (typeof deploymentStage.enumValues)[number];

/** ISO 8601 timestamps per stage. A stage that has not started has no entry. */
export type StageTimings = Partial<
  Record<DeploymentStage, { startedAt: string; finishedAt?: string }>
>;

export const users = pgTable(
  "users",
  {
    id: id(),
    email: text("email").notNull().unique(),
    name: text("name"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("users_email_lowercase", sql`${t.email} = lower(${t.email})`)],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    repoUrl: text("repo_url").notNull(),
    productionBranch: text("production_branch").notNull().default("main"),
    /** The deployment that visitors of the project's address get. */
    activeDeploymentId: uuid("active_deployment_id").references((): AnyPgColumn => deployments.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("projects_owner_id_idx").on(t.ownerId),
    // Slugs become subdomains, so they must be valid DNS labels.
    check("projects_slug_format", sql`${t.slug} ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'`),
  ],
);

export const deployments = pgTable(
  "deployments",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    commitSha: text("commit_sha").notNull(),
    branch: text("branch").notNull(),
    status: deploymentStatus("status").notNull().default("queued"),
    stageTimings: jsonb("stage_timings").$type<StageTimings>().notNull().default({}),
    errorReason: text("error_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: timestamptz("finished_at"),
  },
  (t) => [
    index("deployments_project_id_created_at_idx").on(t.projectId, t.createdAt),
    check("deployments_commit_sha_format", sql`${t.commitSha} ~ '^[0-9a-f]{40}$'`),
    check(
      "deployments_failed_has_reason",
      sql`${t.status} <> 'failed' or ${t.errorReason} is not null`,
    ),
  ],
);

export const buildLogs = pgTable(
  "build_logs",
  {
    deploymentId: uuid("deployment_id")
      .notNull()
      .references(() => deployments.id, { onDelete: "cascade" }),
    /** Counts up from 1 within a deployment, without gaps. */
    seq: integer("seq").notNull(),
    stage: deploymentStage("stage"),
    stream: logStream("stream").notNull().default("stdout"),
    message: text("message").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.deploymentId, t.seq] })],
);

export const domains = pgTable(
  "domains",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    hostname: text("hostname").notNull().unique(),
    /** Null until ownership of the hostname has been proven. */
    verifiedAt: timestamptz("verified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("domains_project_id_idx").on(t.projectId),
    check("domains_hostname_lowercase", sql`${t.hostname} = lower(${t.hostname})`),
  ],
);
