import { clientKey, RateLimiter } from "@dropslop/services/rate-limit";
import { type NextRequest, NextResponse } from "next/server";
import { contentSecurityPolicy, refuse } from "./guard";
import { sessionCookie } from "./session-cookie";
import { readSettings } from "./settings";

/** For each visitor. Someone on the dashboard needs about 30 a minute while a build runs. */
const REQUESTS_PER_MINUTE = 300;
const rate = new RateLimiter(REQUESTS_PER_MINUTE, 60);

// Works without signing in.
const PUBLIC = /^\/(login(\/.*)?|health)$/;

/** Runs before every page and route. Whether a session is valid is decided by the API, on every call. */
export function proxy(request: NextRequest) {
  const settings = readSettings();
  const { pathname } = request.nextUrl;
  const host = request.headers.get("host");
  const status = refuse(
    { method: request.method, path: pathname, host, origin: request.headers.get("origin") },
    settings,
  );
  if (status) return Response.json({ error: "This request did not come from the dashboard" }, { status });

  const visitor = clientKey("local", request.headers.get("cf-connecting-ip"), settings.isPublic);
  const wait = rate.take(visitor);
  if (wait > 0) {
    const error = `Too many requests. Try again in ${wait} seconds.`;
    return Response.json({ error }, { status: 429, headers: { "retry-after": String(wait) } });
  }

  if (settings.githubClientId && !PUBLIC.test(pathname) && !request.cookies.has(sessionCookie(settings))) {
    if (pathname.startsWith("/api/")) return Response.json({ error: "Sign in to continue" }, { status: 401 });
    return NextResponse.redirect(new URL("/login", `${settings.dashboard.protocol}//${host}`));
  }

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = contentSecurityPolicy(nonce, settings.sites, settings.gateway, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy); // Next.js reads the nonce for its own scripts from here
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  if (settings.isPublic) response.headers.set("strict-transport-security", "max-age=31536000");
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image|icon.svg).*)"] };
