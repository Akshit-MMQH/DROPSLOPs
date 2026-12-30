import type { Metadata } from "next";
import Link from "next/link";
import { apiGet } from "../api";
import { AutoRefresh } from "../components/auto-refresh";
import { extentOf, MiniTrack } from "../components/mini-track";
import { Status } from "../components/status";
import { TimeAgo } from "../components/time-ago";
import { isActive } from "../timeline";
import type { ProjectListItem, Usage } from "../types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Projects: DROPSLOP" };

export default async function ProjectsPage() {
  const [projects, usage] = await Promise.all([
    apiGet<ProjectListItem[]>("/projects").then((list) => list ?? []),
    apiGet<Usage>("/usage"),
  ]);
  if (projects.length === 0) {
    return (
      <div className="narrow empty">
        <h1>No projects yet</h1>
        <p className="lead">Give DROPSLOP a public GitHub repository, and watch it go live here.</p>
        <Link href="/new" className="button primary">
          Deploy your first project
        </Link>
      </div>
    );
  }

  const now = Date.now();
  const scale = Math.max(...projects.map(({ latest }) => (latest ? extentOf(latest, now) : 0)), 1);
  return (
    <>
      <AutoRefresh active={projects.some(({ latest }) => latest && isActive(latest.status))} />
      <header className="heading">
        <h1>Projects</h1>
        <Link href="/new" className="button primary">
          New project
        </Link>
      </header>
      <ul className="rows">
        {projects.map(({ slug, name, repoUrl, url, latest }) => (
          <li key={slug}>
            <div className="who">
              <Link href={`/projects/${slug}`} data-row className="cover">
                {name}
              </Link>
              <span>{repoUrl.replace("https://github.com/", "")}</span>
            </div>
            <div className="run">{latest && <MiniTrack deployment={latest} scale={scale} now={now} />}</div>
            <div className="state">
              {latest ? <Status deployment={latest} /> : "Never deployed"}
              {latest && <TimeAgo time={latest.createdAt} />}
            </div>
            <div className="visit">
              {url && (
                <a href={url} target="_blank" rel="noreferrer" aria-label={`Visit ${name}`}>
                  Visit
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
      <p className="note">The bars show the latest deployment of each project, all on the same time scale.</p>
      {usage && <UsageNote {...usage} />}
    </>
  );
}

function UsageNote({ used, quotas }: Usage) {
  return (
    <p className="note">
      You have used {used.buildsPerDay} of {quotas.buildsPerDay} builds and {used.buildMinutesPerDay} of{" "}
      {quotas.buildMinutesPerDay} build minutes in the last 24 hours, {used.projects} of {quotas.projects} projects and{" "}
      {used.storageMb} of {quotas.storageMb} MB of storage.
    </p>
  );
}
