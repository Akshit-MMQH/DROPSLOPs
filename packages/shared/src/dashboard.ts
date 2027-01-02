// What the dashboard and the workspace gateway both have to know to recognise a visitor of the dashboard.

export interface Dashboard {
  dashboard: URL;
  /** Whether other people can reach this installation, through Cloudflare. */
  isPublic: boolean;
}

/** The names that the dashboard answers to. */
export function dashboardHosts({ dashboard, isPublic }: Dashboard): string[] {
  const local = [`127.0.0.1:${dashboard.port}`, `localhost:${dashboard.port}`];
  return [...new Set([dashboard.host, ...(isPublic ? [] : local)])];
}

/** Holds the token of a signed-in visitor. */
export const sessionCookie = (site: Pick<Dashboard, "dashboard">) => `${cookiePrefix(site)}dropslop_session`;

// Browsers only accept this prefix from the exact host over HTTPS, so no other site can plant a cookie.
export const cookiePrefix = ({ dashboard }: Pick<Dashboard, "dashboard">) => (dashboard.protocol === "https:" ? "__Host-" : "");

/** Where the gateway accepts connections, followed by the id of a workspace. In a public setup, this is on the dashboard's own address. */
export const SOCKET_PATH = "/workspace-socket/";

/** The addresses that a page of the dashboard connects to for a workspace. */
export function gatewayOrigins(site: Dashboard, port: number): string[] {
  if (site.isPublic) return [`wss://${site.dashboard.host}`];
  return dashboardHosts(site).map((host) => `ws://${new URL(`http://${host}`).hostname}:${port}`);
}
