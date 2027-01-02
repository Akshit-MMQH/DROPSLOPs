import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { runChecks } from "@dropslop/services/health";
import { clientKey, RateLimiter, Slots } from "@dropslop/services/rate-limit";
import { MAX_MESSAGE_BYTES } from "@dropslop/shared";
import { type Dashboard, dashboardHosts, gatewayOrigins, sessionCookie, SOCKET_PATH } from "@dropslop/shared/dashboard";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { bridge, type Ending } from "./bridge.ts";

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const API_MS = 5000;
/** While the API does not answer, connections stay. After this many checks in a row, nobody knows any more who may have one. */
const MAX_FAILED_CHECKS = 3;

export interface GatewayOptions extends Dashboard {
  port: number;
  apiUrl: string;
  relay: { url: string; token: string };
  limits?: Partial<typeof LIMITS>;
}

const LIMITS = {
  /** For each visitor. A browser tries again after a while when a connection is lost. */
  attemptsPerMinute: 60,
  perWorkspace: 10,
  total: 200,
  checkMs: 30_000,
};

const REASONS: Record<number, string> = {
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  421: "Misdirected Request",
  429: "Too Many Requests",
  503: "Service Unavailable",
};

const workspaceAnswer = z.object({ status: z.string() });

/**
 * Connects browsers to the agents in their workspaces. Who may connect is decided by the API, which is
 * asked before anything else happens. This app has no access to the database or to Docker.
 */
export function createGateway(options: GatewayOptions): { server: Server; stop: () => void } {
  const { apiUrl, relay, isPublic } = options;
  const limits = { ...LIMITS, ...options.limits };
  const attempts = new RateLimiter(limits.attemptsPerMinute, 60);
  const slots = new Slots(limits.perWorkspace, limits.total);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });

  const hosts = gatewayOrigins(options, options.port).map((origin) => new URL(origin).host);
  const origins = dashboardHosts(options).map((host) => `${options.dashboard.protocol}//${host}`);
  const cookie = new RegExp(`(?:^|;\\s*)${sessionCookie(options)}=([A-Za-z0-9_-]{43})(?:;|$)`);

  /** Whether this visitor may use this workspace right now. Returns an HTTP status, which is 200 if so. */
  async function ask(id: string, token: string | undefined): Promise<number> {
    const response = await fetch(`${apiUrl}/workspaces/${id}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      redirect: "error",
      signal: AbortSignal.timeout(API_MS),
    });
    // For a workspace of someone else, the API answers as if it did not exist.
    if (!response.ok) return [401, 404, 429].includes(response.status) ? response.status : 503;
    return workspaceAnswer.parse(await response.json()).status === "running" ? 200 : 409;
  }

  async function connect(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<number> {
    const id = request.url?.startsWith(SOCKET_PATH) ? request.url.slice(SOCKET_PATH.length) : "";
    if (!ID.test(id)) return 404;
    // A malicious page can point its own domain at this computer. The browser still sends that domain as the host.
    if (!hosts.includes(request.headers.host?.toLowerCase() ?? "")) return 421;
    // Any page can open a connection here, and the browser sends the visitor's cookies along. Only the origin tells them apart.
    if (!origins.includes(request.headers.origin ?? "")) return 403;
    const connectingIp = request.headers["cf-connecting-ip"];
    const visitor = clientKey(request.socket.remoteAddress, typeof connectingIp === "string" ? connectingIp : null, isPublic);
    if (attempts.take(visitor) > 0) return 429;

    const token = cookie.exec(request.headers.cookie ?? "")?.[1];
    const status = await ask(id, token);
    if (status !== 200) return status;
    if (socket.destroyed) return 503;
    const release = slots.take(id);
    if (!release) return 429;

    let failed = 0;
    const check = async (): Promise<Ending | null> => {
      const status = await ask(id, token).catch(() => 503);
      failed = status === 503 ? failed + 1 : 0;
      if (status === 401) return "signedOut";
      if (status === 404) return "notFound";
      if (status === 409) return "notRunning";
      return failed >= MAX_FAILED_CHECKS ? "unavailable" : null;
    };
    socket.once("close", release); // In case it closes before it is accepted
    sockets.handleUpgrade(request, socket, head, (browser) => {
      bridge(browser, {
        agent: { url: `${relay.url}/${id}`, headers: { authorization: `Bearer ${relay.token}` } },
        check,
        onEnd: release,
        checkMs: limits.checkMs,
      });
    });
    return 200;
  }

  const server = createServer(async (request, response) => {
    if (request.url !== "/health") return void response.writeHead(404).end();
    const report = await runChecks("workspace-gateway", {
      api: async (signal) => expectStatus(200, await fetch(`${apiUrl}/health`, { signal })),
      relay: async (signal) => {
        const headers = { authorization: `Bearer ${relay.token}` };
        expectStatus(204, await fetch(relay.url.replace(/^ws/, "http"), { headers, signal }));
      },
    });
    response
      .writeHead(report.status === "ok" ? 200 : 503, { "content-type": "application/json" })
      .end(JSON.stringify(report));
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;
  server.maxConnections = 1000;
  server.on("upgrade", async (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    const status = await connect(request, socket, head).catch((error) => {
      console.error("a connection could not be checked:", error instanceof Error ? error.message : error);
      return 503;
    });
    // Before it is accepted, the visitor is nobody. They get no connection at all, not even one that is closed right away.
    if (status !== 200) socket.end(`HTTP/1.1 ${status} ${REASONS[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });
  return {
    server,
    /** Terminals go on without this app, and browsers come back to them. */
    stop() {
      server.close();
      server.closeAllConnections();
      for (const browser of sockets.clients) browser.terminate();
    },
  };
}

function expectStatus(status: number, response: Response) {
  if (response.status !== status) throw new Error(`answered with status ${response.status}`);
}
