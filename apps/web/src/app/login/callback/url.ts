import type { Settings } from "../../../settings";

/** The visitor's own address, because locally that can be localhost or 127.0.0.1. src/proxy.ts has checked it. */
export function callbackUrl({ dashboard }: Settings, request: Request) {
  return new URL("/login/callback", `${dashboard.protocol}//${request.headers.get("host")}`).href;
}
