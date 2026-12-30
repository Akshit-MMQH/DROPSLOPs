import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getUser } from "../../api";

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
    <div className="narrow empty">
      <h1>Sign in</h1>
      <p className="lead">DROPSLOP is only open to people on its list. It reads your GitHub user name and nothing else.</p>
      {typeof problem === "string" && <p role="alert">{PROBLEMS[problem] ?? PROBLEMS.failed}</p>}
      {/* Not a Link, which would load it in advance. */}
      <a href="/login/github" className="button primary">
        Sign in with GitHub
      </a>
    </div>
  );
}
