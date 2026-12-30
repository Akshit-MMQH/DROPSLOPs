import { timingSafeEqual } from "node:crypto";
import { clientKey } from "@dropslop/services/rate-limit";
import { type NextRequest, NextResponse } from "next/server";
import { cookieOptions, sessionCookie, signInCookie } from "../../../session-cookie";
import { readSettings } from "../../../settings";
import { callbackUrl } from "./url";

/** GitHub sends the visitor back here. */
export async function GET(request: NextRequest) {
  const settings = readSettings();
  if (!settings.githubClientId) return new Response(null, { status: 404 });
  const redirectUri = callbackUrl(settings, request);
  const finish = (path: string) => {
    const response = NextResponse.redirect(new URL(path, redirectUri));
    response.cookies.set(signInCookie(settings), "", { ...cookieOptions(settings), maxAge: 0 });
    return response;
  };

  const { searchParams } = request.nextUrl;
  const [state = "", verifier = ""] = (request.cookies.get(signInCookie(settings))?.value ?? "").split(".");
  const returned = searchParams.get("state") ?? "";
  // Without this, someone could sign visitors in to an account that is not theirs.
  if (!state || state.length !== returned.length || !timingSafeEqual(Buffer.from(state), Buffer.from(returned))) {
    return finish("/login?problem=expired");
  }
  const code = searchParams.get("code");
  if (!code) return finish("/login?problem=failed");

  try {
    const client = clientKey("local", request.headers.get("cf-connecting-ip"), settings.isPublic);
    const answer = await fetch(new URL("/sessions", process.env.API_URL), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, verifier, redirectUri, client }),
      cache: "no-store",
    });
    const result = (await answer.json()) as { token: string; expiresAt: string };
    if (answer.status !== 201) {
      const problem = answer.status === 403 ? "not-allowed" : answer.status === 429 ? "too-many" : "failed";
      return finish(`/login?problem=${problem}`);
    }
    const response = finish("/");
    response.cookies.set(sessionCookie(settings), result.token, {
      ...cookieOptions(settings),
      expires: new Date(result.expiresAt),
    });
    return response;
  } catch {
    return finish("/login?problem=failed");
  }
}
