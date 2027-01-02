// The shapes the dashboard gets. Everything in them is recorded data; nothing is estimated.
import { type CacheReport, type Db, deployments, environmentVariables, projects, type StageTimings } from "@dropslop/db";
import { and, asc, desc, eq, getTableColumns, lt } from "drizzle-orm";
import type { Quotas } from "./quotas.ts";

export type { WorkspaceSummary } from "./workspaces.ts";

type Deployment = typeof deployments.$inferSelect;
type Project = typeof projects.$inferSelect;

const RECENT = 30;

export interface DeploymentSummary {
  id: string;
  status: Deployment["status"];
  branch: string;
  commitSha: string;
  stageTimings: StageTimings;
  errorReason: string | null;
  cache: CacheReport | null;
  createdAt: Date;
  finishedAt: Date | null;
  /** Whether visitors of the project's address get this deployment. */
  isLive: boolean;
  /** Where to visit it. Null until it is ready, and after its files were removed. */
  url: string | null;
  /** When the storage cleanup removed the files or the log of this deployment. */
  filesDeletedAt: Date | null;
  logsDeletedAt: Date | null;
}

export interface ProjectSummary {
  slug: string;
  name: string;
  repoUrl: string;
  productionBranch: string;
  /** Null until a deployment has gone live. */
  url: string | null;
}

export interface ProjectListItem extends ProjectSummary {
  createdAt: Date;
  latest: DeploymentSummary | null;
  /** What visitors get. Not the latest one while that is still building, or after it failed. */
  live: DeploymentSummary | null;
}

export interface ProjectDetail extends ProjectSummary {
  /** Newest first. */
  deployments: DeploymentSummary[];
  /** Names only. Values cannot be read back. */
  variables: { name: string; updatedAt: Date }[];
}

export interface DeploymentDetail extends DeploymentSummary {
  project: ProjectSummary;
  /** The last successful deployment before this one, to compare with. */
  previous: DeploymentSummary | null;
}

/** What a user has used, and how much they can use. */
export interface Usage {
  used: Quotas;
  quotas: Quotas;
}

export type Views = ReturnType<typeof createViews>;

/** Every view is limited to what belongs to the given user. For anything else it is as if it did not exist. */
export function createViews(db: Db, sites: URL) {
  const siteUrl = (name: string) => `${sites.protocol}//${name}.${sites.host}`;

  function summarizeProject(project: Project): ProjectSummary {
    const { slug, name, repoUrl, productionBranch, activeDeploymentId } = project;
    return { slug, name, repoUrl, productionBranch, url: activeDeploymentId && siteUrl(slug) };
  }

  function summarize(deployment: Deployment, project: Project): DeploymentSummary {
    const { id, status, branch, commitSha, stageTimings, errorReason, cache, createdAt, finishedAt } = deployment;
    const { filesDeletedAt, logsDeletedAt } = deployment;
    const isLive = project.activeDeploymentId === id;
    const url = status !== "ready" || filesDeletedAt ? null : siteUrl(isLive ? project.slug : id);
    return {
      id, status, branch, commitSha, stageTimings, errorReason, cache, createdAt, finishedAt, isLive, url,
      filesDeletedAt, logsDeletedAt,
    };
  }

  return {
    async projects(userId: string): Promise<ProjectListItem[]> {
      const own = eq(projects.ownerId, userId);
      const [all, latest, live] = await Promise.all([
        db.select().from(projects).where(own),
        db
          .selectDistinctOn([deployments.projectId], getTableColumns(deployments))
          .from(deployments)
          .innerJoin(projects, eq(projects.id, deployments.projectId))
          .where(own)
          .orderBy(deployments.projectId, desc(deployments.createdAt)),
        db
          .select(getTableColumns(deployments))
          .from(deployments)
          .innerJoin(projects, eq(projects.activeDeploymentId, deployments.id))
          .where(own),
      ]);
      const find = (list: Deployment[], project: Project) => {
        const deployment = list.find(({ projectId }) => projectId === project.id);
        return deployment ? summarize(deployment, project) : null;
      };
      return all
        .map((project) => {
          const newest = find(latest, project);
          return {
            ...summarizeProject(project),
            createdAt: project.createdAt,
            latest: newest,
            live: find(live, project),
            activity: (newest?.createdAt ?? project.createdAt).getTime(),
          };
        })
        .sort((a, b) => b.activity - a.activity)
        .map(({ activity: _, ...item }) => item);
    },

    async project(userId: string, slug: string): Promise<ProjectDetail | null> {
      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.slug, slug), eq(projects.ownerId, userId)));
      if (!project) return null;
      const [recent, variables] = await Promise.all([
        db
          .select()
          .from(deployments)
          .where(eq(deployments.projectId, project.id))
          .orderBy(desc(deployments.createdAt))
          .limit(RECENT),
        db
          .select({ name: environmentVariables.name, updatedAt: environmentVariables.updatedAt })
          .from(environmentVariables)
          .where(eq(environmentVariables.projectId, project.id))
          .orderBy(asc(environmentVariables.name)),
      ]);
      return {
        ...summarizeProject(project),
        deployments: recent.map((deployment) => summarize(deployment, project)),
        variables,
      };
    },

    async deployment(userId: string, id: string): Promise<DeploymentDetail | null> {
      const [row] = await db
        .select()
        .from(deployments)
        .innerJoin(projects, eq(projects.id, deployments.projectId))
        .where(and(eq(deployments.id, id), eq(projects.ownerId, userId)));
      if (!row) return null;
      const [previous] = await db
        .select()
        .from(deployments)
        .where(
          and(
            eq(deployments.projectId, row.projects.id),
            eq(deployments.status, "ready"),
            lt(deployments.createdAt, row.deployments.createdAt),
          ),
        )
        .orderBy(desc(deployments.createdAt))
        .limit(1);
      return {
        ...summarize(row.deployments, row.projects),
        project: summarizeProject(row.projects),
        previous: previous ? summarize(previous, row.projects) : null,
      };
    },
  };
}
