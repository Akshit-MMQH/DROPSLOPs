"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Headline } from "../components/headline";
import { Still } from "../components/still";
import tall from "../images/empty-tall.webp";
import wide from "../images/empty-wide.webp";

export default function ErrorPage({ reset }: { reset: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <section className="part dark scene" role="alert">
      <Still wide={wide} tall={tall} first />
      <Headline as="h1" lines={[["No", "*answer*"]]} />
      <div>
        <p className="text">
          This page could not be loaded, because the API did not answer. If this is your computer, check that DROPSLOP
          is still running there. Builds that are already running are not affected.
        </p>
        <button
          type="button"
          className="button primary"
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
    </section>
  );
}
