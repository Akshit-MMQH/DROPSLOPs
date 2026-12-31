"use client";

import Link from "next/link";
import { type CSSProperties, Fragment } from "react";
import { noiseFor, parseLine, type Run, widthOf } from "../lettering";
import { reveal } from "./reveal";

/**
 * A headline as wide as the page, which resolves from scrambled letters. Each line is a list of parts that stay
 * together. On a phone, each part gets a line of its own.
 */
export function Headline({
  as: Tag = "h2",
  lines,
  id,
  href,
  className = "",
  wrap = false,
  liveStop = false,
  front = false,
}: {
  as?: "h1" | "h2";
  lines: string[][];
  id?: string;
  /** Where the whole headline leads. */
  href?: string;
  className?: string;
  /** For names, which can be of any length. */
  wrap?: boolean;
  /** Ends with the amber cube that stands for a live site. */
  liveStop?: boolean;
  /** Draws the first line twice. The copy can fade out and let something in front of the letters. */
  front?: boolean;
}) {
  const parsed = lines.map((parts) => parts.map(parseLine));
  const width = Math.max(...parsed.map((parts) => widthOf(parts.flatMap(spaced))));
  const widthOnPhone = Math.max(...parsed.flat().map(widthOf));
  const text = lines.map((parts) => parts.join(" ").replaceAll("*", "")).join(" ");
  let index = 0;

  const letters = (runs: Run[], isLast: boolean) =>
    runs.map(({ text: run, bold }, at) => {
      const Weight = bold ? "b" : Fragment;
      return (
        <Weight key={at}>
          {[...run].map((letter, position) => {
            if (letter === " ") return " ";
            const i = index++;
            const isStop = liveStop && isLast && at === runs.length - 1 && position === run.length - 1;
            return (
              <i
                key={position}
                className={isStop ? "stop" : undefined}
                data-a={noiseFor(letter, bold, i * 3)}
                data-b={noiseFor(letter, bold, i * 3 + 1)}
                style={{ "--i": i } as CSSProperties}
              >
                {letter}
              </i>
            );
          })}
        </Weight>
      );
    });

  const drawn = parsed.map((parts, line) =>
    parts.map((runs, part) => (
      <Fragment key={part}>
        {part > 0 && " "}
        <span className="phrase">{letters(runs, line === parsed.length - 1 && part === parts.length - 1)}</span>
      </Fragment>
    )),
  );
  const content = (
    <>
      <span className="sr-only">{text}</span>
      {drawn.map((parts, line) => (
        <span key={line} className="line" aria-hidden="true">
          {parts}
        </span>
      ))}
      {front && (
        <span className="line front" aria-hidden="true">
          {drawn[0]}
        </span>
      )}
    </>
  );
  return (
    <Tag
      ref={reveal}
      id={id}
      className={`headline ${wrap ? "wrap" : ""} ${className}`}
      style={{ "--em": width.toFixed(2), "--em-phone": widthOnPhone.toFixed(2) } as CSSProperties}
    >
      {href ? <Link href={href}>{content}</Link> : content}
    </Tag>
  );
}

/** The parts of a line have a space between them. */
const spaced = (runs: Run[], index: number): Run[] => (index > 0 ? [{ text: " ", bold: false }, ...runs] : runs);
