"use client";

import type { LogLine } from "@dropslop/services";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LABELS, type Stage } from "../timeline";

/** Lines are drawn in groups, so that a new line does not redraw the ones before it. */
export const GROUP_SIZE = 200;

/** Adds lines to the last group and starts new ones. Groups that did not change stay the same object. */
export function addToGroups(groups: LogLine[][], lines: LogLine[]): LogLine[][] {
  const result = [...groups];
  let rest = lines;
  while (rest.length > 0) {
    const last = result.at(-1);
    const room = last ? GROUP_SIZE - last.length : 0;
    if (last && room > 0) result[result.length - 1] = [...last, ...rest.slice(0, room)];
    else result.push(rest.slice(0, GROUP_SIZE));
    rest = rest.slice(room > 0 ? room : GROUP_SIZE);
  }
  return result;
}

const Group = memo(function Group({ lines, count }: { lines: LogLine[]; count: number }) {
  return (
    <div className="group">
      {lines.slice(0, count).map((line) => (
        <div key={line.seq} className={`entry ${line.stream}`} data-seq={line.seq} data-stage={line.stage}>
          <span className="seq">{line.seq}</span>
          <time dateTime={line.time}>{new Date(line.time).toLocaleTimeString([], { hour12: false })}</time>
          <span className="stage">{line.stage && LABELS[line.stage].toLowerCase()}</span>
          <span className="message">{line.message}</span>
        </div>
      ))}
    </div>
  );
});

export interface Jump {
  seq: number;
}

export const LogView = memo(function LogView(props: {
  groups: LogLine[][];
  /** How many lines to show, counted from the start. */
  count: number;
  selected: Stage | null;
  /** A new object each time, so that jumping to the same line twice works. */
  jump: Jump | null;
  growing: boolean;
  emptyMessage: string;
}) {
  const { groups, count, selected, jump, growing, emptyMessage } = props;
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const lastTop = useRef(0);

  useLayoutEffect(() => {
    const element = box.current;
    if (!following || !element) return;
    const toEnd = () => element.scrollTo(0, element.scrollHeight);
    toEnd();
    // The site preview appears next to the log at the end, which makes the lines wrap again.
    const observer = new ResizeObserver(toEnd);
    observer.observe(element);
    return () => observer.disconnect();
  }, [following, count]);

  useEffect(() => {
    const element = box.current;
    if (!jump || !element) return;
    setFollowing(false);
    const scroll = () => {
      const line = element.querySelector(`[data-seq="${jump.seq}"]`);
      if (line) element.scrollTop += line.getBoundingClientRect().top - element.getBoundingClientRect().top - 12;
    };
    scroll();
    // Again after the groups around it have been measured, which can move the line.
    const frame = requestAnimationFrame(scroll);
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "nearest" });
    return () => cancelAnimationFrame(frame);
  }, [jump]);

  return (
    <section className="log-panel" aria-label="Build log">
      <div
        ref={box}
        className="log"
        role="region"
        aria-label="Log lines"
        tabIndex={0}
        data-selected={selected ?? undefined}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          // Only scrolling up stops the log from following. New lines also move the end away.
          if (scrollHeight - scrollTop - clientHeight < 24) setFollowing(true);
          else if (scrollTop < lastTop.current) setFollowing(false);
          lastTop.current = scrollTop;
        }}
      >
        {count === 0 && <p className="log-empty">{emptyMessage}</p>}
        {groups.map((lines, index) => {
          const visible = Math.min(lines.length, count - index * GROUP_SIZE);
          return visible > 0 ? <Group key={lines[0]?.seq} lines={lines} count={visible} /> : null;
        })}
      </div>
      {growing && !following && count > 0 && (
        <button type="button" className="button follow" onClick={() => setFollowing(true)}>
          Follow newest lines
        </button>
      )}
    </section>
  );
});
