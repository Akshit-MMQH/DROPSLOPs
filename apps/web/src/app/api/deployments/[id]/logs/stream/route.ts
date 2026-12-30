import type { NextRequest } from "next/server";
import { apiFetch } from "../../../../../../api";

export const dynamic = "force-dynamic";

/** Passes the log stream on from the API, so the browser only ever talks to this app. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URLSearchParams({ after: request.nextUrl.searchParams.get("after") ?? "0" });
  const lastEventId = request.headers.get("last-event-id");

  try {
    const response = await apiFetch(`/deployments/${encodeURIComponent(id)}/logs/stream?${query}`, {
      headers: lastEventId ? { "last-event-id": lastEventId } : {},
      signal: request.signal,
    });
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/json",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
      },
    });
  } catch {
    return Response.json({ error: "The API could not be reached" }, { status: 502 });
  }
}
