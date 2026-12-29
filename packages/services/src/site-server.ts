import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { GetObjectCommand, type GetObjectCommandOutput, S3ServiceException, type S3Client } from "@aws-sdk/client-s3";
import { type Db, deployments, projects } from "@dropslop/db";
import { and, eq, inArray } from "drizzle-orm";
import type { HealthReport } from "./health.ts";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Serves deployed sites. `<project slug>.localhost` is the live deployment of a project, and
 * `<deployment id>.localhost` is always that one deployment. Every site has its own origin, so
 * deployed code can reach neither the dashboard nor other sites.
 */
export function createSiteServer(options: {
  db: Db;
  storage: S3Client;
  bucket: string;
  health?: () => Promise<HealthReport>;
}) {
  const { db, storage, bucket, health } = options;

  async function findDeployment(name: string): Promise<string | null> {
    if (UUID.test(name)) {
      const [deployment] = await db
        .select({ id: deployments.id })
        .from(deployments)
        // "deploying" too, because the worker checks a site here before it goes live.
        .where(and(eq(deployments.id, name), inArray(deployments.status, ["deploying", "ready"])));
      if (deployment) return deployment.id;
    }
    const [project] = await db
      .select({ id: projects.activeDeploymentId })
      .from(projects)
      .where(eq(projects.slug, name));
    return project?.id ?? null;
  }

  /** Returns null if there is no such file. */
  async function open(key: string, range?: string): Promise<GetObjectCommandOutput | null> {
    try {
      return await storage.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range }));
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

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const host = (request.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    const name = /^([a-z0-9-]+)\.localhost$/.exec(host)?.[1];
    if (!name) {
      if (request.url === "/health" && health) {
        const report = await health();
        response
          .writeHead(report.status === "ok" ? 200 : 503, { "content-type": "application/json" })
          .end(JSON.stringify(report));
        return;
      }
      return sendText(response, 404, "No site here. Site addresses look like http://<project>.localhost");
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

  return createServer((request, response) => {
    handle(request, response).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ERR_STREAM_PREMATURE_CLOSE") return; // The visitor left
      if (error.name === "InvalidRange") return sendText(response, 416, "Range not satisfiable");
      console.error("site server:", error.message);
      if (response.headersSent) response.destroy();
      else sendText(response, 500, "Something went wrong");
    });
  });
}

function sendText(response: ServerResponse, status: number, text: string) {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(`${text}\n`);
}
