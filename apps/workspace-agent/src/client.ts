import { type AgentMessage, type ClientMessage, clientMessage, MAX_WATCHES, parseMessage } from "@dropslop/shared";
import type { WebSocket } from "ws";
import { FileError, type Files, problemOf } from "./files.ts";
import type { Viewer } from "./terminal.ts";
import type { Terminals } from "./terminals.ts";

/** Nothing more is sent while this much is waiting to leave. */
const FULL_BYTES = 256 * 1024;
/** Nothing more is read while this many file requests are waiting. */
const MAX_WAITING = 8;

type FileRequest = Extract<ClientMessage, { channel: "files" }>;
type TerminalRequest = Extract<ClientMessage, { channel: "terminal" }>;
type FileAnswer = Extract<AgentMessage, { channel: "files" }>;

/** One connection, which usually is one browser tab. Closing it does not end any terminal. */
export class Client implements Viewer {
  private readonly socket: WebSocket;
  private readonly files: Files;
  private readonly terminals: Terminals;
  private readonly watches = new Map<string, () => void>();
  private work = Promise.resolve();
  private waiting = 0;
  private wasFull = false;
  private onDrained: (() => void) | undefined;

  constructor(socket: WebSocket, files: Files, terminals: Terminals) {
    this.socket = socket;
    this.files = files;
    this.terminals = terminals;
    socket.on("message", (data, isBinary) => {
      const message = isBinary ? null : parseMessage(clientMessage, String(data));
      if (!message) return socket.close(1008, "Invalid message");
      if (message.channel === "terminal") this.useTerminal(message);
      else this.queue(message);
    });
    socket.once("close", () => {
      for (const terminal of terminals) terminal.detach(this);
      for (const stop of this.watches.values()) stop();
      this.watches.clear();
      this.onDrained?.();
    });
    this.sendTerminals();
  }

  send(message: AgentMessage) {
    this.socket.send(JSON.stringify(message), () => {
      if (!this.wasFull || this.isFull()) return;
      this.wasFull = false;
      this.onDrained?.();
      for (const terminal of this.terminals) terminal.pump(this);
    });
  }

  isFull(): boolean {
    if (this.socket.bufferedAmount < FULL_BYTES) return false;
    this.wasFull = true;
    return true;
  }

  sendTerminals() {
    this.send({ channel: "events", type: "terminals", terminals: this.terminals.list() });
  }

  private useTerminal(message: TerminalRequest) {
    if (message.type === "open") return this.openTerminal(message);
    const terminal = this.terminals.get(message.terminal);
    if (!terminal) return; // Closed in another tab. This one was told about it.
    switch (message.type) {
      case "attach":
        return terminal.attach(this, message, message.after);
      case "detach":
        return terminal.detach(this);
      case "input":
        return terminal.input(message.data);
      case "resize":
        return terminal.resize(message);
      case "ack":
        return terminal.ack(this, message.offset);
      case "close":
        return this.terminals.close(terminal.id);
    }
  }

  private openTerminal({ id, cols, rows }: Extract<TerminalRequest, { type: "open" }>) {
    try {
      const terminal = this.terminals.open({ cols, rows });
      if (terminal) this.send({ channel: "terminal", type: "opened", id, terminal: terminal.id });
      else this.send({ channel: "terminal", type: "failed", id, problem: "too-many" });
    } catch (error) {
      console.error("a terminal could not be started:", error);
      this.send({ channel: "terminal", type: "failed", id, problem: "failed" });
    }
  }

  /** One after the other, so that a browser can rely on their order, and only one answer is in memory. */
  private queue(request: FileRequest) {
    this.waiting += 1;
    if (this.waiting >= MAX_WAITING) this.socket.pause();
    this.work = this.work.then(async () => {
      if (this.isFull()) await new Promise<void>((resolve) => (this.onDrained = resolve));
      this.onDrained = undefined;
      if (this.socket.readyState === this.socket.OPEN) this.send(await this.answer(request));
      this.waiting -= 1;
      if (this.waiting < MAX_WAITING) this.socket.resume();
    });
  }

  private async answer(request: FileRequest): Promise<FileAnswer> {
    const { id, path } = request;
    try {
      switch (request.type) {
        case "list":
          return { channel: "files", type: "listed", id, ...(await this.files.list(path)) };
        case "read":
          return { channel: "files", type: "content", id, content: (await this.files.read(path)).toString("base64") };
        case "write":
          await this.files.write(path, Buffer.from(request.content, "base64"));
          break;
        case "rename":
          await this.files.rename(path, request.to);
          break;
        case "delete":
          await this.files.delete(path);
          break;
        case "watch":
          await this.watch(path);
          break;
        case "unwatch":
          this.watches.get(path)?.();
          this.watches.delete(path);
      }
      return { channel: "files", type: "done", id };
    } catch (error) {
      const problem = problemOf(error);
      if (problem === "failed") console.error(`${request.type} failed:`, error);
      return { channel: "files", type: "failed", id, problem };
    }
  }

  private async watch(path: string) {
    if (this.watches.has(path)) return;
    if (this.watches.size >= MAX_WATCHES) throw new FileError("busy");
    const stop = await this.files.watch(path, (change) => {
      if (change !== "gone") return this.send({ channel: "events", type: "changed", path, names: change.names });
      this.watches.delete(path);
      this.send({ channel: "events", type: "gone", path });
    });
    // The connection may have ended while this was starting.
    if (this.socket.readyState === this.socket.OPEN) this.watches.set(path, stop);
    else stop();
  }
}
