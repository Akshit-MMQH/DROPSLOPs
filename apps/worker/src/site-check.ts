import { get } from "node:http";
import { BuildError } from "./errors.ts";

const TIMEOUT_MS = 10_000;

/** Loads the deployment's home page through the site server, the way a visitor would. */
export async function checkSite(port: number, domain: string, deploymentId: string, signal: AbortSignal) {
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const request = get(
      {
        host: "127.0.0.1",
        port,
        // Not fetch, which cannot set Host. The name itself does not resolve on every system.
        headers: { host: `${deploymentId}.${domain}`, accept: "text/html" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      },
      (response) => {
        response.on("error", reject);
        response.on("end", () => resolve(response.statusCode));
        response.resume();
      },
    );
    request.on("error", reject);
  }).catch((error: Error) => {
    signal.throwIfAborted();
    console.error("site check:", error.message);
    throw new BuildError("The site was uploaded, but the site server did not respond");
  });
  if (status !== 200) {
    throw new BuildError(`The site was uploaded, but its home page returned HTTP ${status}`);
  }
}
