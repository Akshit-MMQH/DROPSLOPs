import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { apiGet } from "../../../api";
import { DeploymentView } from "../../../components/deployment-view";
import type { DeploymentDetail } from "../../../types";

type Props = { params: Promise<{ id: string }> };

const getDeployment = cache((id: string) =>
  apiGet<DeploymentDetail>(`/deployments/${encodeURIComponent(id)}`),
);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const deployment = await getDeployment((await params).id);
  return { title: `${deployment?.project.name ?? "Not found"}: DROPSLOP` };
}

export default async function DeploymentPage({ params }: Props) {
  const deployment = await getDeployment((await params).id);
  if (!deployment) notFound();
  return <DeploymentView key={deployment.id} initial={deployment} />;
}
