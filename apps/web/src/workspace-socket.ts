import type { AgentMessage, ClientMessage } from "@dropslop/shared";
import { SOCKET_PATH } from "@dropslop/shared/dashboard";

const FIRST_WAIT_MS = 500;
const LONGEST_WAIT_MS = 15_000;
/** A connection that lasted this long was fine, so the next one is tried soon again. */
const STABLE_MS = 10_000;

/** The gateway has the same name as the dashboard, so that it gets the same cookie. */
export function gatewayUrl(gateway: string[], hostname: string, id: string): string {
  const origin = gateway.find((origin) => new URL(origin).hostname === hostname) ?? gateway[0];
  return `${origin}${SOCKET_PATH}${id}`;
}

/** A connection to a workspace that comes back after it was lost. */
export class WorkspaceSocket {
  private readonly url: string;
  private readonly listeners = new Set<(message: AgentMessage) => void>();
  private readonly changes = new Set<() => void>();
  private socket: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wait = FIRST_WAIT_MS;
  private openedAt = 0;
  state: "connecting" | "open" | "lost" = "connecting";

  constructor(url: string) {
    this.url = url;
  }

  open = () => {
    clearTimeout(this.timer);
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.openedAt = Date.now();
      this.change("open");
    };
    // The gateway has already checked it.
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data) as AgentMessage;
      for (const listener of this.listeners) listener(message);
    };
    socket.onclose = () => {
      if (this.openedAt > 0 && Date.now() - this.openedAt > STABLE_MS) this.wait = FIRST_WAIT_MS;
      this.openedAt = 0;
      // Not all at the same moment when the gateway starts again.
      this.timer = setTimeout(this.open, this.wait * (0.75 + Math.random() / 2));
      this.wait = Math.min(this.wait * 2, LONGEST_WAIT_MS);
      this.change("lost");
    };
  };

  /** Tries right away instead of waiting, for example because the computer has just woken up. */
  retry = () => {
    if (this.state !== "lost" || this.socket?.readyState !== WebSocket.CLOSED) return;
    this.wait = FIRST_WAIT_MS;
    this.open();
  };

  close = () => {
    clearTimeout(this.timer);
    if (!this.socket) return;
    this.socket.onopen = this.socket.onmessage = this.socket.onclose = null;
    this.socket.close();
  };

  /** Returns false if there is no connection. The message is then lost. */
  send = (message: ClientMessage): boolean => {
    if (this.state !== "open") return false;
    this.socket?.send(JSON.stringify(message));
    return true;
  };

  /** Both return a function that ends it. */
  onMessage = (listener: (message: AgentMessage) => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  onChange = (listener: () => void) => {
    this.changes.add(listener);
    return () => void this.changes.delete(listener);
  };

  private change(state: this["state"]) {
    this.state = state;
    for (const listener of this.changes) listener();
  }
}
