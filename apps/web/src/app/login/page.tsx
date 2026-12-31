import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getUser } from "../../api";
import { Headline } from "../../components/headline";
import { Sharpen } from "../../components/reveal";
import { Still } from "../../components/still";
import tall from "../../images/door-tall.webp";
import wide from "../../images/door-wide.webp";

export const metadata: Metadata = { title: "Sign in: DROPSLOP" };

const PROBLEMS: Record<string, string> = {
  "not-allowed": "This GitHub account does not have access. Ask the owner of this DROPSLOP to add it.",
  expired: "Signing in took too long, or was started in another browser. Try again.",
  "too-many": "Too many attempts. Wait a minute, then try again.",
  failed: "GitHub did not confirm the sign-in. Try again.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ problem?: string | string[] }> }) {
  if (await getUser()) redirect("/");
  const { problem } = await searchParams;
  return (
    <section className="part dark scene door">
      <Still wide={wide} tall={tall} first />
      <Headline as="h1" lines={[["Sign", "*in*"]]} />
      <Sharpen>
        <p className="text">
          DROPSLOP puts GitHub repositories online. Only people on its list can come in. It reads your GitHub user name
          and nothing else.
        </p>
        {typeof problem === "string" && <p role="alert">{PROBLEMS[problem] ?? PROBLEMS.failed}</p>}
        {/* Not a Link, which would load it in advance. */}
        <a href="/login/github" className="button primary">
          Sign in with GitHub
        </a>
      </Sharpen>
    </section>
  );
}
