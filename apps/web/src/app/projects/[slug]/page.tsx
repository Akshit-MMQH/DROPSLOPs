import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { apiGet } from "../../../api";
import { AutoRefresh } from "../../../components/auto-refresh";
import { CopyAddress } from "../../../components/copy-address";
import { DeleteProject } from "../../../components/delete-project";
import { DeployButton } from "../../../components/deploy-button";
import { Headline } from "../../../components/headline";
import { PressView } from "../../../components/press-view";
import { Sharpen } from "../../../components/reveal";
import { StageBar } from "../../../components/stage-bar";
import { Stamp } from "../../../components/stamp";
import { Status } from "../../../components/status";
import { TimeAgo } from "../../../components/time-ago";
import { Variables } from "../../../components/variables";
import { extentOf, formatDuration, isActive, readTrace } from "../../../timeline";
import type { DeploymentSummary, ProjectDetail } from "../../../types";
import "./project.css";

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
  const scale = Math.max(...deployments.map((deployment) => extentOf(deployment, now) ?? 0), 1);
  const live = deployments.find(({ isLive }) => isLive);
  const trace = live ? readTrace(live.stageTimings) : null;
  return (
    <>
      <AutoRefresh active={deployments.some(({ status }) => isActive(status))} />
      <section className="part dark project">
        <PressView
          trace={trace}
          at={trace?.total ?? trace?.segments.at(-1)?.start ?? 0}
          motion="resting"
          live={live !== undefined}
        />
        <Headline as="h1" lines={[[`*${name}*`]]} wrap />
        <Sharpen className="about">
          <dl className="facts">
            <div>
              <dt>Repository</dt>
              <dd>
                <a href={repoUrl}>{repoUrl.replace("https://github.com/", "")}</a>
              </dd>
            </div>
            <div>
              <dt>Production branch</dt>
              <dd>{productionBranch}</dd>
            </div>
            <div>
              <dt>Live</dt>
              <dd>
                {url && live ? (
                  <>
                    {new URL(url).host}, since <TimeAgo time={live.finishedAt ?? live.createdAt} />
                  </>
                ) : (
                  "Not yet"
                )}
              </dd>
            </div>
          </dl>
          <div className="buttons">
            {url && (
              <a className="button primary" href={url} target="_blank" rel="noreferrer">
                Visit site
              </a>
            )}
            <DeployButton repoUrl={repoUrl} branch={productionBranch} primary={!url} />
            {url && <CopyAddress url={url} name={name} />}
          </div>
        </Sharpen>
      </section>

      <section className="part light" aria-labelledby="deployments">
        <Headline id="deployments" lines={[["*Deployments*"]]} />
        {deployments.length === 0 ? (
          <p className="text lead">Nothing has been deployed yet. Deploy the latest commit to put this project live.</p>
        ) : (
          <>
            <ol className="runs">
              {deployments.map((deployment) => (
                <Run key={deployment.id} deployment={deployment} scale={scale} now={now} />
              ))}
            </ol>
            <p className="label faint note">All bars share one time scale: a longer bar is a slower deployment.</p>
          </>
        )}
      </section>

      <Variables slug={project.slug} variables={variables} />
      <DeleteProject slug={project.slug} name={name} />
    </>
  );
}

function Run({ deployment, scale, now }: { deployment: DeploymentSummary; scale: number; now: number }) {
  const { id, commitSha, branch, status, errorReason, createdAt } = deployment;
  const trace = readTrace(deployment.stageTimings);
  const active = isActive(status);
  let duration = "No timing";
  if (active) duration = trace ? "Running" : "Waiting";
  else if (trace) duration = trace.total === null ? "Interrupted" : formatDuration(trace.total);
  return (
    <li>
      <p className="commit">
        <Stamp commit={commitSha} />
        <Link href={`/deployments/${id}`} data-row>
          {commitSha.slice(0, 7)}
        </Link>
        <span className="faint">{branch}</span>
      </p>
      <div className="time">
        {trace && (
          <StageBar
            trace={trace}
            end={extentOf(deployment, now) ?? 0}
            scale={scale}
            state={active ? "running" : status === "failed" ? "failed" : ""}
          />
        )}
        <span>{duration}</span>
      </div>
      <p className="when">
        <Status deployment={deployment} />
        <span className="faint">
          <TimeAgo time={createdAt} />
        </span>
      </p>
      {errorReason && <p className="reason">{errorReason}</p>}
    </li>
  );
}
