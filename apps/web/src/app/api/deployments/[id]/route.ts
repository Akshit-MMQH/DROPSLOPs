import { forward } from "../../../../api";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return forward(`/deployments/${encodeURIComponent((await params).id)}`);
}
