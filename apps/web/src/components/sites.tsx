"use client";

import Link from "next/link";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { widthOf } from "../lettering";
import { durationOf, extentOf, formatClock, formatDuration, isActive, LABELS, readTrace, type Stage, STAGES } from "../timeline";
import type { DeploymentSummary, ProjectListItem } from "../types";
import { CopyAddress } from "./copy-address";
import { StageBar } from "./stage-bar";
import { STAGE_IMAGES } from "./stages";
import { Stamp } from "./stamp";
import { Status } from "./status";
import { TimeAgo } from "./time-ago";

/** A pointer that only passes over a panel does not open it. */
const INTENT_MS = 90;
/** A site only starts to load once its panel stays open, and the page has come to rest. */
const PREVIEW_MS = 350;

/** Every project as a numbered panel. One is always open, so that nothing below them moves. */
export function Sites({ projects, now }: { projects: ProjectListItem[]; now: number }) {
  const [chosen, setChosen] = useState<string>();
  const open = projects.some(({ slug }) => slug === chosen) ? chosen : projects[0]?.slug;
  /** Where a row was when it was tapped. On a phone, the panel above it closes and would pull it away. */
  const tapped = useRef<{ row: HTMLElement; top: number }>(null);
  useLayoutEffect(() => {
    if (!tapped.current) return;
    const { row, top } = tapped.current;
    tapped.current = null;
    window.scrollBy({ top: row.getBoundingClientRect().top - top, behavior: "instant" });
  }, [chosen]);

  return (
    <ol className="sites">
      {projects.map((project, index) => (
        <Site
          key={project.slug}
          project={project}
          number={index + 1}
          now={now}
          isOpen={project.slug === open}
          onOpen={(row) => {
            if (row) tapped.current = { row, top: row.getBoundingClientRect().top };
            setChosen(project.slug);
          }}
        />
      ))}
    </ol>
  );
}

function Site({
  project,
  number,
  now,
  isOpen,
  onOpen,
}: {
  project: ProjectListItem;
  number: number;
  now: number;
  isOpen: boolean;
  /** With the row if it was tapped. */
  onOpen: (row?: HTMLElement) => void;
}) {
  const { slug, name, url, latest, live } = project;
  const active = latest !== null && isActive(latest.status);
  const present = useServerTime(now, active);
  const elapsed = (latest && extentOf(latest, present)) ?? 0;
  const intent = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The first tap opens the panel, the second one the project. A mouse and the keyboard open it before. */
  const isFirstTap = useRef(false);
  useEffect(() => () => clearTimeout(intent.current), []);

  return (
    <li
      className="site"
      data-open={isOpen || undefined}
      onPointerEnter={({ pointerType }) => {
        if (pointerType === "mouse") intent.current = setTimeout(() => onOpen(), INTENT_MS);
      }}
      onPointerLeave={() => clearTimeout(intent.current)}
      onPointerDown={({ pointerType }) => {
        isFirstTap.current = pointerType !== "mouse" && !isOpen;
      }}
      onFocus={({ target }) => {
        if (target.matches(":focus-visible")) onOpen();
      }}
    >
      <div className="head">
        <span className="number" aria-hidden="true">
          {String(number).padStart(2, "0")}
        </span>
        <h3 style={{ "--em": widthOf([{ text: name, bold: true }]).toFixed(2) } as CSSProperties}>
          <Link
            href={`/projects/${slug}`}
            data-row
            aria-expanded={isOpen}
            aria-controls={`site-${slug}`}
            onClick={(event) => {
              if (event.detail === 0 || !isFirstTap.current) return;
              event.preventDefault();
              onOpen(event.currentTarget);
            }}
          >
            {name}
          </Link>
        </h3>
        <p className="when">
          {latest ? (
            <>
              <span role="status">
                <span className="sr-only">{name}: </span>
                <Status deployment={latest} />
              </span>
              <span>{active && latest.status !== "queued" ? formatClock(elapsed) : <TimeAgo time={latest.createdAt} />}</span>
            </>
          ) : (
            <span>Never deployed</span>
          )}
        </p>
      </div>
      <div className="body" id={`site-${slug}`}>
        <div className="inner">
          <div className="facts">
            <div>
              <Address project={project} />
              {latest && <Progress deployment={latest} isFirst={!live} />}
              {latest?.status === "failed" && url && <p className="text">The version before it is still live.</p>}
            </div>
            {live && <Layers deployment={live} />}
            <p className="buttons">
              {url && (
                <a className="button primary" href={url} target="_blank" rel="noreferrer">
                  Visit <span className="sr-only">{name}</span>
                </a>
              )}
              {latest && !latest.isLive && (
                <Link className={url ? "button" : "button primary"} href={`/deployments/${latest.id}`}>
                  {active ? "Follow the build" : latest.status === "ready" ? "See the preview" : "See the log"}
                  <span className="sr-only"> of {name}</span>
                </Link>
              )}
              {url && <CopyAddress url={url} name={name} />}
              <Link className="plain label" href={`/projects/${slug}`}>
                Details <span className="sr-only">of {name}</span>
              </Link>
            </p>
          </div>
          <Preview url={url} version={live?.id} stage={active && latest ? stageOf(latest) : undefined} isOpen={isOpen} />
        </div>
      </div>
    </li>
  );
}

function Address({ project: { url, repoUrl, live } }: { project: ProjectListItem }) {
  return (
    <p className="address">
      {live && <Stamp commit={live.commitSha} />}
      <span>{url ? new URL(url).host : repoUrl.replace("https://", "")}</span>
    </p>
  );
}

const DOING: Record<Stage, string> = {
  clone: "Cloning the repository.",
  install: "Installing packages.",
  build: "Running the build.",
  upload: "Uploading the site.",
  activate: "Opening the new site like a visitor would.",
};

function Progress({ deployment, isFirst }: { deployment: DeploymentSummary; isFirst: boolean }): ReactNode {
  const { status, errorReason, branch, commitSha, isLive } = deployment;
  const trace = readTrace(deployment.stageTimings);
  const stage = trace?.segments.at(-1)?.stage;
  if (status === "queued") return <p className="text">Waiting for the build worker. It builds one deployment at a time.</p>;
  if (isActive(status)) {
    return (
      <p className="text">
        {stage && DOING[stage]}
        {stage === "install" && isFirst && " A first build can take minutes, because it downloads every package."}
      </p>
    );
  }
  if (errorReason) return <p className="text reason">{errorReason}</p>;
  if (status !== "ready") return null;
  return (
    <p className="text">
      Commit {commitSha.slice(0, 7)} on {branch}
      {trace?.total != null && `, built in ${formatDuration(trace.total)}`}
      {isLive ? "." : ". Not live, but ready to look at."}
    </p>
  );
}

/** The live build, as long as its stages took. */
function Layers({ deployment }: { deployment: DeploymentSummary }) {
  const trace = readTrace(deployment.stageTimings);
  if (!trace) return null;
  const timed = STAGES.flatMap((stage) => {
    const seconds = durationOf(trace, stage);
    return seconds === null ? [] : [{ stage, seconds }];
  });
  return (
    <div className="layers">
      <StageBar trace={trace} />
      <dl>
        {timed.map(({ stage, seconds }) => (
          <div key={stage}>
            <dt>
              <i className={stage} />
              {LABELS[stage]}
            </dt>
            <dd>{formatDuration(seconds)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const stageOf = ({ stageTimings }: DeploymentSummary) => readTrace(stageTimings)?.segments.at(-1)?.stage;

/** The deployed site itself, small and only to look at. Before the first one is live: how far the build is. */
function Preview({
  url,
  version,
  stage,
  isOpen,
}: {
  url: string | null;
  version: string | undefined;
  /** The one that is running. */
  stage: Stage | undefined;
  isOpen: boolean;
}) {
  const [wanted, setWanted] = useState(false);
  const [loaded, setLoaded] = useState<string>();
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) {
      const timer = setTimeout(() => setWanted(false), 600);
      return () => clearTimeout(timer);
    }
    if (!frame.current) return;
    // Starting a whole site keeps the browser busy for a moment, which would show while the page is moving.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isNear = false;
    const wait = () => {
      clearTimeout(timer);
      if (isNear) timer = setTimeout(load, PREVIEW_MS);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        isNear = entries.at(-1)!.isIntersecting;
        wait();
      },
      { rootMargin: "50% 0px" },
    );
    const stop = () => {
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("scroll", wait);
    };
    const load = () => {
      stop();
      setWanted(true);
    };
    observer.observe(frame.current);
    window.addEventListener("scroll", wait, { passive: true });
    return stop;
  }, [isOpen]);
  if (!url && stage) {
    return (
      <div ref={frame} className="preview">
        <img src={STAGE_IMAGES[stage].src} alt="" loading="lazy" />
      </div>
    );
  }
  return (
    <div ref={frame} className={url ? "preview framed" : "preview empty"}>
      {url && wanted ? (
        <iframe
          key={version}
          src={url}
          // Same-origin refers to the site's own address, which is not this page's.
          sandbox="allow-scripts allow-same-origin"
          // Nothing in there can be clicked, or take the focus. "Visit" opens the site.
          inert
          tabIndex={-1}
          aria-hidden="true"
          scrolling="no"
          loading="lazy"
          className={loaded === version ? "loaded" : undefined}
          onLoad={() => setLoaded(version)}
        />
      ) : (
        !url && <p>Nothing live yet</p>
      )}
    </div>
  );
}

/** The time on the server, which goes on while `running`. Clocks of visitors can be wrong. */
function useServerTime(now: number, running: boolean): number {
  const [passed, setPassed] = useState({ since: now, ms: 0 });
  useEffect(() => {
    if (!running) return;
    const start = performance.now();
    const timer = setInterval(() => setPassed({ since: now, ms: performance.now() - start }), 1000);
    return () => clearInterval(timer);
  }, [now, running]);
  return running && passed.since === now ? now + passed.ms : now;
}
