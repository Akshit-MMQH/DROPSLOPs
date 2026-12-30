// The shapes the dashboard gets. Everything in them is recorded data; nothing is estimated.
import { type CacheReport, type Db, deployments, environmentVariables, projects, type StageTimings } from "@dropslop/db";
import { and, asc, desc, eq, lt } from "drizzle-orm";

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
  /** Where to visit it. Null until it is ready. */
  url: string | null;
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
  latest: DeploymentSummary | null;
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

export function createViews(db: Db, sitesPort: number) {
  const siteUrl = (name: string) => `http://${name}.localhost:${sitesPort}`;

  function summarizeProject(project: Project): ProjectSummary {
    const { slug, name, repoUrl, productionBranch, activeDeploymentId } = project;
    return { slug, name, repoUrl, productionBranch, url: activeDeploymentId && siteUrl(slug) };
  }

  function summarize(deployment: Deployment, project: Project): DeploymentSummary {
    const { id, status, branch, commitSha, stageTimings, errorReason, cache, createdAt, finishedAt } = deployment;
    const isLive = project.activeDeploymentId === id;
    const url = status !== "ready" ? null : siteUrl(isLive ? project.slug : id);
    return { id, status, branch, commitSha, stageTimings, errorReason, cache, createdAt, finishedAt, isLive, url };
  }

  return {
    async projects(): Promise<ProjectListItem[]> {
      const [all, latest] = await Promise.all([
        db.select().from(projects),
        db
          .selectDistinctOn([deployments.projectId])
          .from(deployments)
          .orderBy(deployments.projectId, desc(deployments.createdAt)),
      ]);
      const byProject = new Map(latest.map((deployment) => [deployment.projectId, deployment]));
      return all
        .map((project) => {
          const deployment = byProject.get(project.id);
          return {
            ...summarizeProject(project),
            latest: deployment ? summarize(deployment, project) : null,
            activity: (deployment?.createdAt ?? project.createdAt).getTime(),
          };
        })
        .sort((a, b) => b.activity - a.activity)
        .map(({ activity: _, ...item }) => item);
    },

    async project(slug: string): Promise<ProjectDetail | null> {
      const [project] = await db.select().from(projects).where(eq(projects.slug, slug));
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

    async deployment(id: string): Promise<DeploymentDetail | null> {
      const [row] = await db
        .select()
        .from(deployments)
        .innerJoin(projects, eq(projects.id, deployments.projectId))
        .where(eq(deployments.id, id));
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
