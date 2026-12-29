import { apiGet } from "../../../../api";
import type { DeploymentDetail } from "../../../../types";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const deployment = await apiGet<DeploymentDetail>(`/deployments/${encodeURIComponent(id)}`);
    if (!deployment) return Response.json({ error: "Deployment not found" }, { status: 404 });
    return Response.json(deployment);
  } catch {
    return Response.json({ error: "The API could not be reached" }, { status: 502 });
  }
}
