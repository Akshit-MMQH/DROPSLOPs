"use client";

import type { LogLine } from "@dropslop/services";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { followLog, type LogEnd } from "../../../follow-log";

/** Lines arrive one by one. Adding them in groups keeps the page fast during a burst. */
const RENDER_MS = 100;

const Lines = memo(function Lines({ lines }: { lines: LogLine[] }) {
  return lines.map((line) => (
    <div key={line.seq} className={`line ${line.stream}`} data-seq={line.seq}>
      <span className="seq">{line.seq}</span>
      <time dateTime={line.time}>{new Date(line.time).toLocaleTimeString()}</time>
      <span className="stage">{line.stage}</span>
      <span className="message">{line.message}</span>
    </div>
  ));
});

export function BuildLog({ deploymentId }: { deploymentId: string }) {
  const [groups, setGroups] = useState<LogLine[][]>([]);
  const [connected, setConnected] = useState(false);
  const [end, setEnd] = useState<LogEnd | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    let waiting: LogLine[] = [];
    const show = () => {
      if (waiting.length === 0) return;
      const group = waiting;
      waiting = [];
      setGroups((current) => [...current, group]);
    };
    const timer = setInterval(show, RENDER_MS);
    const stop = followLog(`/api/deployments/${deploymentId}/logs/stream`, {
      onLine: (line) => waiting.push(line),
      onConnection: setConnected,
      onEnd: (result) => {
        show();
        setEnd(result);
      },
    });
    return () => {
      stop();
      clearInterval(timer);
      setGroups([]);
    };
  }, [deploymentId]);

  // Follow new lines, unless the reader has scrolled up.
  useLayoutEffect(() => {
    if (atBottom.current && groups.length > 0) box.current?.scrollTo(0, box.current.scrollHeight);
  }, [groups]);

  const state = end
    ? `${end.status}${end.errorReason ? `: ${end.errorReason}` : ""}`
    : connected
      ? "Live"
      : "Connecting…";

  return (
    <>
      <p role="status">{state}</p>
      <div
        ref={box}
        className="log"
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          atBottom.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
      >
        {groups.map((lines) => (
          <Lines key={lines[0]?.seq} lines={lines} />
        ))}
      </div>
    </>
  );
}
