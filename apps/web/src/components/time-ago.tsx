"use client";

import { useEffect, useState } from "react";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
];
const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function describe(time: string): string {
  const seconds = (Date.now() - Date.parse(time)) / 1000;
  const unit = UNITS.find(([, size]) => seconds >= size);
  return unit ? format.format(-Math.floor(seconds / unit[1]), unit[0]) : "just now";
}

export function TimeAgo({ time }: { time: string }) {
  const [, update] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => update((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  // The server and the browser may be a moment, and a time zone, apart.
  return (
    <time dateTime={time} title={new Date(time).toLocaleString()} suppressHydrationWarning>
      {describe(time)}
    </time>
  );
}
