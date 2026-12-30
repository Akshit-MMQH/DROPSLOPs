"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

export default function ErrorPage({ reset }: { reset: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="narrow empty" role="alert">
      <h1>This page could not be loaded</h1>
      <p className="lead">
        The API did not answer. If this is your computer, check that DROPSLOP is still running there. Builds
        that are already running are not affected.
      </p>
      <button
        type="button"
        className="primary"
        disabled={pending}
        onClick={() =>
          start(() => {
            router.refresh();
            reset();
          })
        }
      >
        {pending ? "Trying…" : "Try again"}
      </button>
    </div>
  );
}
