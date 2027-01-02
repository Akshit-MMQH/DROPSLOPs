import { cookiePrefix } from "@dropslop/shared/dashboard";
import type { Settings } from "./settings.ts";

export { sessionCookie } from "@dropslop/shared/dashboard";

type Site = Pick<Settings, "dashboard">;
const isSecure = ({ dashboard }: Site) => dashboard.protocol === "https:";

/** Ties the answer from GitHub to the browser that asked for it. */
export const signInCookie = (site: Site) => `${cookiePrefix(site)}dropslop_sign_in`;

export const cookieOptions = (site: Site) =>
  // Lax, because the visitor comes back from GitHub by following a link.
  ({ httpOnly: true, secure: isSecure(site), sameSite: "lax", path: "/" }) as const;
