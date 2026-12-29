import type { LogLine } from "@dropslop/services";
import type { StatusUpdate } from "./types.ts";

export interface LogEnd {
  status: string;
  errorReason: string | null;
}

/** The server sends something at least every 5 seconds, so a longer silence means a dead connection. */
const SILENCE_MS = 15_000;
const RETRY_MS = 1000;

/**
 * Follows a build log until it ends, across any number of lost connections. EventSource reconnects
 * by itself in most cases, but not after an error response (such as while the API restarts), and
 * it does not notice a connection that has silently died. This covers both.
 */
export function followLog(
  url: string,
  handlers: {
    onLine: (line: LogLine) => void;
    onStatus: (status: StatusUpdate) => void;
    onEnd: (end: LogEnd) => void;
    onConnection: (connected: boolean) => void;
  },
): () => void {
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;

  function connectIn(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(connect, ms);
  }

  function connect() {
    source?.close();
    const current = new EventSource(`${url}?after=${last}`);
    source = current;
    connectIn(SILENCE_MS);

    const alive = () => {
      connectIn(SILENCE_MS);
      handlers.onConnection(true);
    };
    current.addEventListener("open", alive);
    current.addEventListener("ping", alive);
    current.addEventListener("line", (event) => {
      alive();
      const line = JSON.parse(event.data) as LogLine;
      if (line.seq <= last) return;
      last = line.seq;
      handlers.onLine(line);
    });
    current.addEventListener("status", (event) => {
      alive();
      handlers.onStatus(JSON.parse(event.data) as StatusUpdate);
    });
    current.addEventListener("end", (event) => {
      stop();
      handlers.onEnd(JSON.parse(event.data) as LogEnd);
    });
    current.addEventListener("error", () => {
      handlers.onConnection(false);
      // Otherwise the browser is already reconnecting.
      if (current.readyState === EventSource.CLOSED) connectIn(RETRY_MS);
    });
  }

  function stop() {
    clearTimeout(timer);
    source?.close();
  }

  connect();
  return stop;
}
