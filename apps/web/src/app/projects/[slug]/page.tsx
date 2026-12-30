import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { apiGet } from "../../../api";
import { AutoRefresh } from "../../../components/auto-refresh";
import { DeleteProject } from "../../../components/delete-project";
import { DeployButton } from "../../../components/deploy-button";
import { extentOf, MiniTrack } from "../../../components/mini-track";
import { Status } from "../../../components/status";
import { TimeAgo } from "../../../components/time-ago";
import { Variables } from "../../../components/variables";
import { isActive } from "../../../timeline";
import type { ProjectDetail } from "../../../types";

type Props = { params: Promise<{ slug: string }> };

const getProject = cache((slug: string) => apiGet<ProjectDetail>(`/projects/${encodeURIComponent(slug)}`));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const project = await getProject((await params).slug);
  return { title: `${project?.name ?? "Not found"}: DROPSLOP` };
}

export default async function ProjectPage({ params }: Props) {
  const project = await getProject((await params).slug);
  if (!project) notFound();

  const now = Date.now();
  const { name, repoUrl, productionBranch, url, deployments, variables } = project;
  const scale = Math.max(...deployments.map((deployment) => extentOf(deployment, now)), 1);
  return (
    <>
      <AutoRefresh active={deployments.some(({ status }) => isActive(status))} />
      <header className="heading">
        <div>
          <h1>{name}</h1>
          <p className="sub">
            <a href={repoUrl}>{repoUrl.replace("https://github.com/", "")}</a>
            <span>Production branch: {productionBranch}</span>
          </p>
        </div>
        <div className="buttons">
          <DeployButton repoUrl={repoUrl} branch={productionBranch} primary={!url} />
          {url && (
            <a className="button primary" href={url} target="_blank" rel="noreferrer">
              Visit site
            </a>
          )}
        </div>
      </header>

      <h2>Deployments</h2>
      {deployments.length === 0 ? (
        <p className="lead">Nothing has been deployed yet. Deploy the latest commit to put this project live.</p>
      ) : (
        <>
          <ul className="rows">
            {deployments.map((deployment) => (
              <li key={deployment.id}>
                <div className="who">
                  <Link href={`/deployments/${deployment.id}`} data-row className="cover mono">
                    {deployment.commitSha.slice(0, 7)}
                  </Link>
                  <span>{deployment.branch}</span>
                </div>
                <div className="run">
                  <MiniTrack deployment={deployment} scale={scale} now={now} />
                </div>
                <div className="state">
                  <Status deployment={deployment} />
                  <TimeAgo time={deployment.createdAt} />
                </div>
                {deployment.errorReason && <p className="reason">{deployment.errorReason}</p>}
              </li>
            ))}
          </ul>
          <p className="note">All bars share one time scale, so a longer bar is a slower deployment.</p>
        </>
      )}

      <Variables slug={project.slug} variables={variables} />
      <DeleteProject slug={project.slug} name={name} />
    </>
  );
}
