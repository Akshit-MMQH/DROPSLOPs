"use client";

import { useEffect, useState } from "react";

export function CopyAddress({ url, name }: { url: string; name: string }) {
  const [result, setResult] = useState<"Copied" | "Not copied" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 2500);
    return () => clearTimeout(timer);
  }, [result]);

  return (
    <>
      <button
        type="button"
        className="button"
        aria-label={`Copy address of ${name}`}
        onClick={() =>
          navigator.clipboard.writeText(url).then(
            () => setResult("Copied"),
            () => setResult("Not copied"),
          )
        }
      >
        {result ?? "Copy address"}
      </button>
      <span className="sr-only" role="status">
        {result}
      </span>
    </>
  );
}
