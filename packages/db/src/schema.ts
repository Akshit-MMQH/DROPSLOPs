import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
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

export const workspaceStatus = pgEnum("workspace_status", [
  "creating",
  "running",
  "sleeping",
  "waking",
  "failed",
  "deleted",
]);

export type WorkspaceStatus = (typeof workspaceStatus.enumValues)[number];

export const logStream = pgEnum("log_stream", ["stdout", "stderr", "system"]);

export type DeploymentStage = (typeof deploymentStage.enumValues)[number];

/** ISO 8601 timestamps per stage. A stage that has not started has no entry. */
export type StageTimings = Partial<
  Record<DeploymentStage, { startedAt: string; finishedAt?: string }>
>;

/** What the dependency cache did for one deployment. All times were measured, in milliseconds. */
export type CacheReport =
  | {
      status: "hit";
      bytes: number;
      restoreMs: number;
      installMs: number;
      /** How long the install took that filled this cache. */
      coldInstallMs: number;
      savedMs: number;
    }
  | { status: "miss"; installMs?: number; saveMs?: number; bytes?: number }
  /** There is no lockfile, so nothing could be cached. */
  | { status: "off" };

export const users = pgTable(
  "users",
  {
    id: id(),
    /** Null for people who sign in with GitHub, which is not asked for it. */
    email: text("email").unique(),
    name: text("name"),
    /** GitHub's number for the account. Unlike the name, it never changes and is never given to someone else. */
    githubId: bigint("github_id", { mode: "number" }).unique(),
    /** In lowercase, as it was when they last signed in. */
    githubLogin: text("github_login"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("users_email_lowercase", sql`${t.email} = lower(${t.email})`),
    check("users_github_login_lowercase", sql`${t.githubLogin} = lower(${t.githubLogin})`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the token in the browser's cookie, so a copy of this table lets nobody in. */
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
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
    /** Null if nothing was installed, or for deployments from before there was a cache. */
    cache: jsonb("cache").$type<CacheReport>(),
    /** Size of the uploaded site. Null if nothing was uploaded. */
    outputBytes: bigint("output_bytes", { mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: timestamptz("finished_at"),
    /** When the storage cleanup removed the site's files, or its log. */
    filesDeletedAt: timestamptz("files_deleted_at"),
    logsDeletedAt: timestamptz("logs_deleted_at"),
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

/** Values are encrypted by the API and only ever decrypted by the build worker. */
export const environmentVariables = pgTable(
  "environment_variables",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    encryptedValue: text("encrypted_value").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.name] }),
    check("environment_variables_name_format", sql`${t.name} ~ '^[A-Za-z_][A-Za-z0-9_]{0,127}$'`),
  ],
);

/** Downloaded packages, stored at cache/{projectId}/{key}.tar. */
export const dependencyCaches = pgTable(
  "dependency_caches",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** A hash of the three columns below. */
    key: text("key").notNull(),
    packageManager: text("package_manager").notNull(),
    nodeVersion: text("node_version").notNull(),
    lockfileHash: text("lockfile_hash").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    /** How long the install took without a cache. Later deployments compare with it. */
    installMs: integer("install_ms").notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamptz("last_used_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.key] })],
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

/** A container with a copy of a repository, for working on it. Deleted ones keep their row. */
export const workspaces = pgTable(
  "workspaces",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Null after the project was deleted, which is only possible once the workspace is. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    repoUrl: text("repo_url").notNull(),
    branch: text("branch").notNull(),
    /** Only changed by `transition` in packages/services. */
    status: workspaceStatus("status").notNull().default("creating"),
    /** Why it failed, or why it fell asleep without being asked to. */
    reason: text("reason"),
    /** When the repository was complete in the volume. It is never cloned again after that. */
    clonedAt: timestamptz("cloned_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("workspaces_owner_id_idx").on(t.ownerId),
    index("workspaces_project_id_idx").on(t.projectId),
    check("workspaces_failed_has_reason", sql`${t.status} <> 'failed' or ${t.reason} is not null`),
  ],
);
