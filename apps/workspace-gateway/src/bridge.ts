import { agentMessage, CLOSE, clientMessage, MAX_MESSAGE_BYTES, parseMessage } from "@dropslop/shared";
import { WebSocket } from "ws";
import type { z } from "zod";

/** Once this much waits for one side, nothing more is read from the other one. */
const FULL_BYTES = 1024 * 1024;
/** How much may come from one side in a second. More than a terminal can print, and still a small part of what this app can handle. */
const BYTES_PER_SECOND = 16 * 1024 * 1024;
/** Small messages cost time too, so each one counts as a bit more than its length. */
const MESSAGE_COST = 1000;
const CONNECT_MS = 10_000;
const CLOSE_MS = 5000;

export type Ending = keyof typeof CLOSE;

export interface BridgeOptions {
  /** Where the agent is, and what it takes to get there. The agent never sees these headers. */
  agent: { url: string; headers: Record<string, string> };
  /** Says why the visitor may no longer be connected, or null. Called regularly, and when the agent is gone. */
  check: () => Promise<Ending | null>;
  /** Called exactly once. */
  onEnd: () => void;
  /** Between two checks. Also how long either side may be silent or stuck. */
  checkMs: number;
}

/**
 * Connects a browser with the agent in a workspace. Each message is checked and written anew, so neither
 * side can send the other anything but valid messages. Neither side can fill the memory of this app.
 */
export function bridge(browser: WebSocket, options: BridgeOptions) {
  const agent = new WebSocket(options.agent.url, {
    headers: options.agent.headers,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
    handshakeTimeout: CONNECT_MS,
  });
  let ended = false;
  const end = (why: Ending) => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    agent.terminate();
    browser.resume(); // Or it would not notice the answer to this
    browser.close(CLOSE[why], why);
    setTimeout(() => browser.terminate(), CLOSE_MS).unref();
    options.onEnd();
  };
  /** The agent is gone. Most of the time, that is because its workspace is. */
  const lost = async () => end((await options.check().catch(() => null)) ?? "unavailable");

  const silent = new Set<WebSocket>();
  const timer = setInterval(() => {
    // A side that does not answer is gone, or it is stuck and the other side has been waiting for it all this time.
    if (silent.has(browser)) browser.terminate();
    if (silent.has(agent)) return end("unavailable");
    for (const socket of [browser, agent]) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      silent.add(socket);
      socket.ping();
    }
    options.check().then((why) => why && end(why), (error) => console.error("checking a connection:", error));
  }, options.checkMs);
  for (const socket of [browser, agent]) {
    socket.on("pong", () => silent.delete(socket));
    socket.on("message", () => silent.delete(socket));
    socket.on("error", () => {}); // It closes after this
  }

  browser.pause(); // Until there is someone to pass its messages on to
  agent.once("open", () => browser.resume());
  browser.once("close", () => end("unavailable"));
  agent.once("close", lost);
  pass(browser, agent, clientMessage, () => end("invalid"));
  pass(agent, browser, agentMessage, () => end("invalid"));
}

/** Passes on messages as fast as the receiver takes them, and not faster than the limit. */
function pass<T>(from: WebSocket, to: WebSocket, schema: z.ZodType<T>, onInvalid: () => void) {
  let isFull = false;
  let waits = false;
  let used = 0;
  let second = 0;
  const update = () => (isFull || waits ? from.pause() : from.resume());

  from.on("message", (data, isBinary) => {
    if (to.readyState !== WebSocket.OPEN) return;
    const text = isBinary ? "" : String(data);
    const message = parseMessage(schema, text);
    if (!message) return onInvalid();
    to.send(JSON.stringify(message), () => {
      if (!isFull || to.bufferedAmount >= FULL_BYTES / 2) return;
      isFull = false;
      update();
    });
    if (to.bufferedAmount >= FULL_BYTES) isFull = true;

    const now = Date.now();
    if (now - second >= 1000) {
      second = now;
      used = 0;
    }
    used += text.length + MESSAGE_COST;
    if (used > BYTES_PER_SECOND && !waits) {
      waits = true;
      setTimeout(() => {
        waits = false;
        update();
      }, second + 1000 - now).unref();
    }
    if (isFull || waits) from.pause();
  });
}
