import type { HealthReport } from "@dropslop/services";
import { getApiHealth } from "../../api-health";

export const dynamic = "force-dynamic";

export async function GET() {
  const status = (await getApiHealth())?.status === "ok" ? "ok" : "error";
  const report: HealthReport = { service: "web", status, checks: { api: status } };
  return Response.json(report, { status: status === "ok" ? 200 : 503 });
}
