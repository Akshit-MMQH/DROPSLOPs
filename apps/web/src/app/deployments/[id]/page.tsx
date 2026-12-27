import Link from "next/link";
import { notFound } from "next/navigation";
import { BuildLog } from "./build-log";

export default async function DeploymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const response = await fetch(`${process.env.API_URL}/deployments/${encodeURIComponent(id)}`, {
    cache: "no-store",
  });
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error("The deployment could not be loaded");
  const deployment = (await response.json()) as { branch: string; commitSha: string };

  return (
    <main>
      <p>
        <Link href="/">New deployment</Link>
      </p>
      <h1>
        {deployment.branch} @ <code>{deployment.commitSha.slice(0, 7)}</code>
      </h1>
      <BuildLog deploymentId={id} />
    </main>
  );
}
