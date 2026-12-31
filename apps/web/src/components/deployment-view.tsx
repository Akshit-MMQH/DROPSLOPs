"use client";

import type { LogLine } from "@dropslop/services";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { followLog } from "../follow-log";
import { compare, formatDuration, isActive, LABELS, readTrace, type Stage, STAGES, stageAt } from "../timeline";
import type { DeploymentDetail } from "../types";
import { CopyAddress } from "./copy-address";
import { DeployButton } from "./deploy-button";
import "./deployment.css";
import { Headline } from "./headline";
import { useNow, useShortcuts, useTicker } from "./hooks";
import { addToGroups, type Jump, LogView } from "./log-view";
import { PressView } from "./press-view";
import { Stamp } from "./stamp";
import { describeStatus, Status } from "./status";
import { TimeAgo } from "./time-ago";
import { Readouts, Timeline } from "./timeline";

/** Lines arrive one by one. Adding them in batches keeps the page fast during a burst. */
const RENDER_MS = 100;
const SPEEDS = [1, 4, 16];

export function DeploymentView({ initial }: { initial: DeploymentDetail }) {
  const [deployment, setDeployment] = useState(initial);
  const [groups, setGroups] = useState<LogLine[][]>([]);
  const [connected, setConnected] = useState(true);
  const [loadedLog, setLoadedLog] = useState(false);
  const [selected, setSelected] = useState<Stage | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  /** Seconds into the replay, or null when showing the present. */
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const clockOffset = useRef(0);
  const id = initial.id;

  useEffect(() => {
    let waiting: LogLine[] = [];
    let retry: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (waiting.length === 0) return;
      const lines = waiting;
      waiting = [];
      setGroups((current) => addToGroups(current, lines));
    };
    // Only the API knows the address of the site, and whether this deployment is the live one.
    const reload = async () => {
      try {
        const response = await fetch(`/api/deployments/${id}`);
        if (!response.ok) throw new Error();
        setDeployment((await response.json()) as DeploymentDetail);
      } catch {
        retry = setTimeout(reload, 2000);
      }
    };
    const timer = setInterval(show, RENDER_MS);
    const stop = followLog(`/api/deployments/${id}/logs/stream`, {
      onLine: (line) => waiting.push(line),
      onConnection: setConnected,
      onStatus: ({ now, ...status }) => {
        clockOffset.current = Date.parse(now) - Date.now();
        setDeployment((current) => ({ ...current, ...status }));
      },
      onEnd: () => {
        show();
        setLoadedLog(true);
        void reload();
      },
    });
    return () => {
      stop();
      clearInterval(timer);
      clearTimeout(retry);
      setGroups([]);
    };
  }, [id]);

  const { project, status, errorReason } = deployment;
  const active = isActive(status);
  const failed = status === "failed";
  const trace = useMemo(() => readTrace(deployment.stageTimings), [deployment.stageTimings]);
  const previous = useMemo(
    () => (deployment.previous ? readTrace(deployment.previous.stageTimings) : null),
    [deployment.previous],
  );
  const difference = useMemo(() => (status === "ready" ? compare(trace, previous) : null), [status, trace, previous]);

  const now = useNow(active);
  const lastStart = trace?.segments.at(-1)?.start ?? 0;
  const present =
    trace?.total != null && !active
      ? trace.total
      : active && trace && now !== null
        ? Math.max(lastStart, (now + clockOffset.current - trace.origin) / 1000)
        : lastStart;
  const at = playhead ?? present;

  // Replay
  const total = active ? null : (trace?.total ?? null);
  const canReplay = total !== null && loadedLog;
  useTicker(playing, (elapsed) => {
    const next = (playhead ?? 0) + (elapsed / 1000) * speed;
    if (total === null || next >= total) leaveReplay();
    else setPlayhead(next);
  });
  function leaveReplay() {
    setPlaying(false);
    setPlayhead(null);
  }
  function toggleReplay() {
    if (playhead === null) setPlayhead(0);
    setSelected(null);
    setPlaying(!playing);
  }

  // Log
  const lines = useMemo(() => groups.flat(), [groups]);
  const count = useMemo(() => {
    if (playhead === null || !trace) return lines.length;
    const until = trace.origin + playhead * 1000;
    const next = lines.findIndex((line) => Date.parse(line.time) > until);
    return next === -1 ? lines.length : next;
  }, [lines, playhead, trace]);
  const select = useCallback(
    (stage: Stage) => {
      const index = lines.findIndex((line) => line.stage === stage);
      setSelected(stage);
      const line = lines[index];
      if (!line) return;
      if (index >= count) {
        // The replay has not reached it yet.
        setPlaying(false);
        setPlayhead(null);
      }
      setJump({ seq: line.seq });
    },
    [lines, count],
  );

  // Show what went wrong without being asked.
  const failedStage = failed ? trace?.segments.at(-1)?.stage : undefined;
  useEffect(() => {
    if (failedStage) setSelected(failedStage);
  }, [failedStage]);

  useShortcuts((key) => {
    const stage = STAGES[Number(key) - 1];
    if (stage && trace?.segments.some((segment) => segment.stage === stage)) select(stage);
    else if (key === "r" && canReplay) toggleReplay();
    else if (key === "Escape" && playhead !== null) leaveReplay();
    else return false;
    return true;
  });

  const word = describeStatus(deployment);
  useEffect(() => {
    document.title = `${word}: ${project.name}`;
  }, [word, project.name]);

  const currentStage = active && trace ? stageAt(trace, present) : null;
  const announcement = active
    ? currentStage
      ? `${LABELS[currentStage]} started`
      : "Waiting for the build worker"
    : failed
      ? `Failed. ${errorReason}`
      : `${word}.`;

  const moment = {
    trace,
    previous,
    cache: deployment.cache,
    at,
    active,
    failed,
    replaying: playhead !== null,
    selected,
    onSelect: select,
  };

  return (
    <article className="deployment">
      <p className="sr-only" role="status">
        {announcement}
      </p>

      <section className="part dark now">
        <div className="upper">
          <PressView
            trace={trace}
            at={at}
            motion={active || playing ? "running" : playhead !== null ? "held" : "resting"}
            speed={playing ? speed : 1}
            live={deployment.isLive}
            failed={failed}
            expected={active ? (previous?.total ?? 0) : 0}
          />
          <Headline as="h1" lines={[[`*${project.name}*`]]} href={`/projects/${project.slug}`} wrap />
          <p className="sub">
            <Status deployment={deployment} />
            <span>
              <Stamp commit={deployment.commitSha} />{" "}
              <a href={`${project.repoUrl}/commit/${deployment.commitSha}`}>{deployment.commitSha.slice(0, 7)}</a> on{" "}
              {deployment.branch}
            </span>
            <TimeAgo time={deployment.createdAt} />
          </p>
          {trace && (active || trace.total !== null) && (
            <p className="clock">
              {at < 60 ? (
                <>
                  {at.toFixed(1)}
                  <small>s</small>
                </>
              ) : (
                formatDuration(at)
              )}
              <span>
                {playhead !== null && total !== null ? `of ${formatDuration(total)}` : active ? "elapsed" : "total"}
              </span>
            </p>
          )}
          {failed && (
            <div className="failure cut">
              <h2 className="title">
                {failedStage ? `Failed during ${LABELS[failedStage].toLowerCase()}` : "Failed before it started"}
              </h2>
              <p>{errorReason}</p>
            </div>
          )}
          <div className="buttons">
            {deployment.url && (
              <a className="button primary" href={deployment.url} target="_blank" rel="noreferrer">
                Visit site
              </a>
            )}
            {!active && <DeployButton repoUrl={project.repoUrl} branch={deployment.branch} primary={failed} />}
            {deployment.url && <CopyAddress url={deployment.url} name={project.name} />}
          </div>
        </div>

        {/* Always there, so that nothing moves when the build ends */}
        <div className="transport">
          {total !== null && (
            <>
              {playhead !== null && (
                <button type="button" className="plain" onClick={leaveReplay}>
                  Exit replay
                </button>
              )}
              <label className="speed">
                <span className="sr-only">Replay speed</span>
                <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
                  {SPEEDS.map((value) => (
                    <option key={value} value={value}>
                      {value}× speed
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="button" onClick={toggleReplay} disabled={!canReplay}>
                {playing ? "Pause" : playhead !== null ? "Resume" : "Replay"}
              </button>
            </>
          )}
        </div>
        <Timeline
          {...moment}
          onScrub={
            canReplay
              ? (position) => {
                  setPlaying(false);
                  setPlayhead(position >= total ? null : position);
                }
              : undefined
          }
        />
      </section>

      <section className="part light times" aria-label="Stages">
        <Readouts {...moment} />
        <p className="text comparison">
          <Comparison deployment={deployment} difference={difference} />
          {deployment.cache?.status === "hit" && deployment.cache.savedMs > 0 && (
            <>
              {" "}
              The cache saved {formatDuration(deployment.cache.savedMs / 1000)}, measured against the install that filled
              it.
            </>
          )}
          {deployment.filesDeletedAt && " Its files were deleted to save space, because newer deployments replaced it."}
        </p>
      </section>

      <section className="part dark output">
        <Headline lines={[["Build", "*log*"]]} />
        {!connected && !loadedLog && (
          <p role="alert">Connection lost. Reconnecting; the log will continue where it stopped.</p>
        )}
        <div className={deployment.url ? "panels with-site" : "panels"}>
          <LogView
            groups={groups}
            count={count}
            selected={selected}
            jump={jump}
            growing={active || playing}
            emptyMessage={
              playhead !== null || active
                ? "No output yet."
                : deployment.logsDeletedAt
                  ? "This log was deleted, because the deployment is no longer recent."
                  : loadedLog
                    ? "This deployment has no log."
                    : "Loading the log…"
            }
          />
          {deployment.url && (
            <section className="result" aria-labelledby="site-title">
              <h3 id="site-title" className="mono">
                <a href={deployment.url} target="_blank" rel="noreferrer">
                  {new URL(deployment.url).host}
                </a>
              </h3>
              <iframe
                src={deployment.url}
                title={`Preview of ${project.name}`}
                // Same-origin refers to the site's own address, which is not this page's.
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                loading="lazy"
              />
            </section>
          )}
        </div>
      </section>
    </article>
  );
}

function Comparison({
  deployment: { previous },
  difference,
}: {
  deployment: DeploymentDetail;
  difference: ReturnType<typeof compare>;
}) {
  if (!previous) return "There is no earlier successful deployment to compare with.";
  const link = (
    <>
      <Link href={`/deployments/${previous.id}`} className="mono">
        {previous.commitSha.slice(0, 7)}
      </Link>{" "}
      (<TimeAgo time={previous.createdAt} />)
    </>
  );
  if (!difference) return <>Outlined: the previous successful deployment, {link}.</>;
  const { seconds, slowest } = difference;
  const amount = formatDuration(seconds);
  const verdict = Math.abs(seconds) < 0.1 ? "As fast as" : seconds > 0 ? `${amount} slower than` : `${amount} faster than`;
  return (
    <>
      <b>{verdict}</b> the previous deployment, {link}.
      {slowest && ` ${LABELS[slowest.stage]} got slower, by ${formatDuration(slowest.seconds)}.`}
    </>
  );
}
