import type { Settings } from "./settings.ts";

type Site = Pick<Settings, "dashboard">;
const isSecure = ({ dashboard }: Site) => dashboard.protocol === "https:";
// Browsers only accept this prefix from the exact host over HTTPS, so no other site can plant a cookie.
const prefix = (site: Site) => (isSecure(site) ? "__Host-" : "");

export const sessionCookie = (site: Site) => `${prefix(site)}dropslop_session`;
/** Ties the answer from GitHub to the browser that asked for it. */
export const signInCookie = (site: Site) => `${prefix(site)}dropslop_sign_in`;

export const cookieOptions = (site: Site) =>
  // Lax, because the visitor comes back from GitHub by following a link.
  ({ httpOnly: true, secure: isSecure(site), sameSite: "lax", path: "/" }) as const;
