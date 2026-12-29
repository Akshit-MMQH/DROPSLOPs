import { once } from "node:events";
import { type Db, deployments } from "@dropslop/db";
import { followLog, type LogEvent } from "@dropslop/services";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { z } from "zod";

export const sequence = z.coerce.number().int().min(0).max(2 ** 31 - 1);

const idParams = z.object({ id: z.uuid() });

// Only lines have an id. The browser therefore keeps the last line's number through the other
// events, and sends it back as Last-Event-ID when it reconnects.
function format(event: LogEvent): string {
  if (event.type === "line") {
    return `id: ${event.line.seq}\nevent: line\ndata: ${JSON.stringify(event.line)}\n\n`;
  }
  if (event.type === "status") {
    // The server's time lets the browser correct for a wrong clock when it draws a running stage.
    return `event: status\ndata: ${JSON.stringify({ ...event.status, now: new Date() })}\n\n`;
  }
  if (event.type === "idle") return "event: ping\ndata: {}\n\n";
  const { status, errorReason } = event;
  return `event: end\ndata: ${JSON.stringify({ status, errorReason })}\n\n`;
}

export function logEventRoutes(app: FastifyInstance, { db, redis }: { db: Db; redis: Redis }) {
  /**
   * Streams the log as Server-Sent Events: "line", "status" when a stage starts or ends, "ping" when nothing happens, and a final "end".
   * Continues after Last-Event-ID, or after `?after=` for clients that cannot set the header.
   */
  app.get("/deployments/:id/logs/stream", async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const [deployment] = params.success
      ? await db.select({ id: deployments.id }).from(deployments).where(eq(deployments.id, params.data.id))
      : [];
    if (!deployment) return reply.code(404).send({ error: "Deployment not found" });

    const query = request.query as { after?: string };
    // The header wins: the browser repeats the original URL each time it reconnects.
    const after = sequence.safeParse(request.headers["last-event-id"] || query.after || 0);
    if (!after.success) return reply.code(400).send({ error: "Invalid Last-Event-ID" });

    const response = reply.raw;
    const closed = new AbortController();
    response.on("close", () => closed.abort());
    response.on("error", () => closed.abort());
    reply.hijack();
    response.writeHead(200, {
      "content-type": "text/event-stream",
      // no-transform stops proxies from compressing the stream, which would hold back lines.
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    });
    response.write("retry: 1000\n\n");

    try {
      const events = followLog({
        db,
        redis,
        deploymentId: deployment.id,
        after: after.data,
        signal: closed.signal,
      });
      for await (const event of events) {
        if (closed.signal.aborted) break;
        // Wait for slow clients instead of holding the whole log in memory for them.
        if (!response.write(format(event))) await once(response, "drain", { signal: closed.signal });
      }
      response.end();
    } catch (error) {
      if (closed.signal.aborted) return;
      request.log.error(error);
      // Without an "end" event the browser reconnects and continues where it was.
      response.destroy();
    }
  });
}
