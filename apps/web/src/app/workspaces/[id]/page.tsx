import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { apiGet } from "../../../api";
import { AutoRefresh } from "../../../components/auto-refresh";
import { Headline } from "../../../components/headline";
import { WorkspaceTerminals } from "../../../components/workspace-terminals";
import { readSettings } from "../../../settings";
import type { WorkspaceSummary } from "../../../types";
import "./workspace.css";

type Props = { params: Promise<{ id: string }> };

const getWorkspace = cache((id: string) => apiGet<WorkspaceSummary>(`/workspaces/${encodeURIComponent(id)}`));
const nameOf = ({ repoUrl }: WorkspaceSummary) => repoUrl.split("/").at(-1) ?? repoUrl;

const STATES: Record<WorkspaceSummary["status"], string> = {
  creating: "Getting its files from GitHub",
  waking: "Waking up",
  running: "Running",
  sleeping: "Asleep. Its files are kept.",
  failed: "Failed. Its files are kept.",
  deleted: "Deleted",
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const workspace = await getWorkspace((await params).id);
  return { title: `${workspace ? `${nameOf(workspace)} workspace` : "Not found"}: DROPSLOP` };
}

export default async function WorkspacePage({ params }: Props) {
  const workspace = await getWorkspace((await params).id);
  if (!workspace) notFound();
  const { id, project, repoUrl, branch, status, reason } = workspace;
  return (
    <section className="part dark workspace">
      <AutoRefresh active={status === "creating" || status === "waking"} />
      <Headline as="h1" lines={[[`*${nameOf(workspace)}*`]]} wrap />
      <dl className="facts">
        <div>
          <dt>Repository</dt>
          <dd>
            <a href={repoUrl}>{repoUrl.replace("https://github.com/", "")}</a>
          </dd>
        </div>
        <div>
          <dt>Branch</dt>
          <dd>{branch}</dd>
        </div>
        {project && (
          <div>
            <dt>Project</dt>
            <dd>
              <Link href={`/projects/${project}`}>{project}</Link>
            </dd>
          </div>
        )}
        <div>
          <dt>Workspace</dt>
          <dd role="status">{STATES[status]}</dd>
        </div>
      </dl>
      {status === "running" ? <WorkspaceTerminals id={id} gateway={readSettings().gateway} /> : reason && <p className="text">{reason}</p>}
    </section>
  );
}
