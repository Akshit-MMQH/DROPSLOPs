import { dashboardHosts } from "@dropslop/shared/dashboard";
import type { Settings } from "./settings.ts";

const READS = ["GET", "HEAD", "OPTIONS"];

/**
 * Decides whether a request may go ahead. Returns null if so, or the status to refuse it with.
 *
 * - Host: a malicious page can point its own domain at this computer (DNS rebinding). The browser then
 *   treats this app as part of that page, but still sends that domain as the host.
 * - Origin: a page on another site can send forms and requests here, along with the visitor's cookies.
 */
export function refuse(
  request: { method: string; path: string; host: string | null; origin: string | null },
  settings: Pick<Settings, "dashboard" | "isPublic">,
): number | null {
  const host = request.host?.toLowerCase() ?? "";
  // `pnpm start` checks this from the same machine, whatever the public address is.
  if (request.path === "/health" && host.startsWith("127.0.0.1:")) return null;
  if (!dashboardHosts(settings).includes(host)) return 421;
  if (READS.includes(request.method)) return null;
  return request.origin === `${settings.dashboard.protocol}//${host}` ? null : 403;
}

/** Everything a page may load or connect to. The preview of a deployed site and the workspace gateway are the only things from elsewhere. */
export function contentSecurityPolicy(nonce: string, sites: URL, gateway: string[], development: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self' ${development ? "ws:" : gateway.join(" ")}`,
    `frame-src ${sites.protocol}//*.${sites.host}`,
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; ");
}
