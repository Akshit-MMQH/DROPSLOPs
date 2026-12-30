import { createHash, randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { cookieOptions, signInCookie } from "../../../session-cookie";
import { readSettings } from "../../../settings";
import { callbackUrl } from "../callback/url";

const MINUTES = 10;

/** Sends the visitor to GitHub. Asks for no permissions, so GitHub only tells who they are. */
export function GET(request: NextRequest) {
  const settings = readSettings();
  if (!settings.githubClientId) return new Response(null, { status: 404 });
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: settings.githubClientId,
    redirect_uri: callbackUrl(settings, request),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    allow_signup: "false",
  }).toString();
  const response = NextResponse.redirect(url);
  response.cookies.set(signInCookie(settings), `${state}.${verifier}`, { ...cookieOptions(settings), maxAge: MINUTES * 60 });
  return response;
}
