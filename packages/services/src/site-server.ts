import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { GetObjectCommand, type GetObjectCommandOutput, S3ServiceException, type S3Client } from "@aws-sdk/client-s3";
import { type Db, deployments, projects } from "@dropslop/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { HealthReport } from "./health.ts";
import { clientKey, RateLimiter, Slots } from "./rate-limit.ts";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Every request that is being answered holds a storage connection, so there must be more of those. */
const MAX_REQUESTS = 250;
export const SITE_STORAGE_SOCKETS = MAX_REQUESTS + 50;

const LIMITS = {
  /** For each visitor. */
  requestsPerMinute: 1200,
  requestsAtOnce: 50,
  /**
   * A visitor who stops reading, or sends nothing, is disconnected after this time. On Linux it can take
   * twice as long, because Node.js waits once more if part of an answer has not been sent.
   */
  idleMs: 30_000,
};

/**
 * Serves deployed sites. With the host "localhost", `<project slug>.localhost` is the live
 * deployment of a project, and `<deployment id>.localhost` is always that one deployment. Every
 * site has its own origin, so deployed code can reach neither the dashboard nor other sites.
 */
export function createSiteServer(options: {
  db: Db;
  storage: S3Client;
  bucket: string;
  /** The domain that all sites are under. */
  host?: string;
  /** Whether requests come through Cloudflare, which says who the visitor is. */
  isPublic?: boolean;
  limits?: Partial<typeof LIMITS>;
  health?: () => Promise<HealthReport>;
}) {
  const { db, storage, bucket, host: domain = "localhost", isPublic = false, health } = options;
  const limits = { ...LIMITS, ...options.limits };
  const rate = new RateLimiter(limits.requestsPerMinute, 60);
  const slots = new Slots(limits.requestsAtOnce, MAX_REQUESTS);
  const answering = new WeakSet<Socket>();

  async function findDeployment(name: string): Promise<string | null> {
    if (UUID.test(name)) {
      const [deployment] = await db
        .select({ id: deployments.id })
        .from(deployments)
        // "deploying" too, because the worker checks a site here before it goes live.
        .where(
          and(
            eq(deployments.id, name),
            inArray(deployments.status, ["deploying", "ready"]),
            isNull(deployments.filesDeletedAt),
          ),
        );
      if (deployment) return deployment.id;
    }
    const [project] = await db
      .select({ id: projects.activeDeploymentId })
      .from(projects)
      .where(eq(projects.slug, name));
    return project?.id ?? null;
  }

  /** Returns null if there is no such file. */
  async function read(key: string, signal: AbortSignal, range?: string): Promise<GetObjectCommandOutput | null> {
    try {
      return await storage.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range }), {
        abortSignal: signal,
      });
    } catch (error) {
      if (error instanceof S3ServiceException && error.name === "NoSuchKey") return null;
      throw error;
    }
  }

  async function send(
    request: IncomingMessage,
    response: ServerResponse,
    file: GetObjectCommandOutput,
    status = file.ContentRange ? 206 : 200,
  ) {
    const body = file.Body as Readable;
    if (response.destroyed) {
      body.destroy(); // Otherwise it would hold its storage connection forever
      return;
    }
    response.setHeader("cache-control", "no-cache"); // Ask every time, because a new deployment can go live
    response.setHeader("x-content-type-options", "nosniff");
    if (file.ETag) response.setHeader("etag", file.ETag);
    if (status === 200 && file.ETag && request.headers["if-none-match"] === file.ETag) {
      body.destroy();
      response.writeHead(304).end();
      return;
    }
    response.writeHead(status, {
      "content-type": file.ContentType ?? "application/octet-stream",
      "accept-ranges": "bytes",
      ...(file.ContentLength !== undefined && { "content-length": file.ContentLength }),
      ...(file.ContentRange && { "content-range": file.ContentRange }),
    });
    if (request.method === "HEAD") {
      body.destroy();
      response.end();
      return;
    }
    await pipeline(body, response);
  }

  async function handle(request: IncomingMessage, response: ServerResponse, signal: AbortSignal) {
    const host = (request.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    const name = host.endsWith(`.${domain}`) ? host.slice(0, -domain.length - 1) : "";
    if (!/^[a-z0-9-]+$/.test(name)) {
      if (request.url === "/health" && health && host === "127.0.0.1") {
        const report = await health();
        response
          .writeHead(report.status === "ok" ? 200 : 503, { "content-type": "application/json" })
          .end(JSON.stringify(report));
        return;
      }
      return sendText(response, 404, `No site here. Site addresses look like <project>.${domain}`);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("allow", "GET, HEAD");
      return sendText(response, 405, "Method not allowed");
    }

    const [rawPath = "/", query] = (request.url ?? "/").split(/\?(.*)/s);
    let path: string;
    try {
      path = decodeURIComponent(rawPath).replace(/\/{2,}/g, "/");
    } catch {
      return sendText(response, 400, "Bad request");
    }
    if (!path.startsWith("/") || path.includes("\0") || path.split("/").some((part) => part === ".." || part === ".")) {
      return sendText(response, 400, "Bad request");
    }

    const deploymentId = await findDeployment(name);
    if (!deploymentId) return sendText(response, 404, "There is no live site at this address");
    const key = (file: string) => `deployments/${deploymentId}${file}`;
    const open = (key: string, range?: string) => read(key, signal, range);

    if (path.endsWith("/")) {
      const index = await open(key(`${path}index.html`));
      if (index) return send(request, response, index);
    } else {
      const file = (await open(key(path), request.headers.range)) ?? (await open(key(`${path}.html`)));
      if (file) return send(request, response, file);
      const index = await open(key(`${path}/index.html`));
      if (index) {
        // Relative links on the page only work with the slash.
        (index.Body as Readable).destroy();
        const location = `${encodeURI(path)}/${query ? `?${query}` : ""}`;
        response.writeHead(307, { location }).end();
        return;
      }
    }

    const notFound = await open(key("/404.html"));
    if (notFound) return send(request, response, notFound, 404);
    // Single-page apps handle their own routes, so they get their home page for every page address.
    const isPage = request.headers.accept?.includes("text/html") && !/\.[^/]+$/.test(path);
    const home = isPage ? await open(key("/index.html")) : null;
    if (home) return send(request, response, home, 200);
    return sendText(response, 404, "Page not found");
  }

  const server = createServer((request, response) => {
    const { socket } = request;
    // Browsers and Cloudflare wait for an answer before they send the next request on a connection.
    if (answering.has(socket)) return void socket.destroy();

    const visitor = clientKey(socket.remoteAddress, request.headers["cf-connecting-ip"] as string | undefined, isPublic);
    const wait = rate.take(visitor);
    const release = wait === 0 ? slots.take(visitor) : null;
    if (!release) {
      response.setHeader("retry-after", String(wait || 1));
      return sendText(response, 429, "Too many requests. Try again in a moment.");
    }
    answering.add(socket);
    const left = new AbortController();
    response.once("close", () => {
      answering.delete(socket);
      left.abort();
      release();
    });

    handle(request, response, left.signal).catch((error: NodeJS.ErrnoException) => {
      if (left.signal.aborted || error.code === "ERR_STREAM_PREMATURE_CLOSE") return; // The visitor left
      if (error.name === "InvalidRange") return sendText(response, 416, "Range not satisfiable");
      console.error("site server:", error.message);
      if (response.headersSent) response.destroy();
      else sendText(response, 500, "Something went wrong");
    });
  });
  server.setTimeout(limits.idleMs);
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.maxConnections = 5000;
  return server;
}

function sendText(response: ServerResponse, status: number, text: string) {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(`${text}\n`);
}
