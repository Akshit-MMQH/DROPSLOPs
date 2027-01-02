import { type AgentMessage, KEPT_OUTPUT, MAX_OUTPUT, OUTPUT_WINDOW } from "@dropslop/shared";

/** The program stops printing while even the fastest browser is this far behind. Less than what is kept, so that nobody misses anything. */
const PAUSE_BYTES = KEPT_OUTPUT / 2;
const RESUME_BYTES = OUTPUT_WINDOW;
/** A browser that shows nothing for this long no longer holds up the program. */
const STALLED_MS = 5000;
/** How long a program may take to end after its terminal was closed. */
const END_MS = 2000;
const LINE_SEARCH = 4096;

export interface Size {
  cols: number;
  rows: number;
}

/** What is needed of node-pty. */
export interface Pty {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal: string): void;
  onData(listener: (data: Buffer) => void): unknown;
  onExit(listener: (event: { exitCode: number }) => void): unknown;
}

/** A browser that is connected to the agent. */
export interface Viewer {
  send(message: AgentMessage): void;
  /** Whether what was sent before is still waiting to leave. */
  isFull(): boolean;
}

/** The last output of a terminal, in a buffer that never grows. Positions count from its very first byte. */
export class Recent {
  private readonly buffer: Buffer;
  end = 0;

  constructor(size: number) {
    this.buffer = Buffer.alloc(size);
  }

  get start() {
    return Math.max(0, this.end - this.buffer.length);
  }

  add(data: Buffer) {
    const size = this.buffer.length;
    const kept = data.subarray(Math.max(0, data.length - size));
    const at = (this.end + data.length - kept.length) % size;
    const first = kept.copy(this.buffer, at);
    kept.copy(this.buffer, 0, first);
    this.end += data.length;
  }

  /** At most `max` bytes, and possibly fewer although there are more. Only valid until the next `add`. */
  read(from: number, max: number): Buffer {
    const at = from % this.buffer.length;
    return this.buffer.subarray(at, Math.min(at + Math.min(max, this.end - from), this.buffer.length));
  }

  /** Where to start reading after something was lost: with a whole line, if one starts soon. */
  get firstLine() {
    if (this.start === 0) return 0;
    const line = this.read(this.start, LINE_SEARCH).indexOf("\n");
    return this.start + line + 1;
  }
}

interface Position {
  /** Everything before this was sent. */
  sent: number;
  /** Everything before this was shown. */
  shown: number;
  /** It has not shown anything for a while. */
  stalled: boolean;
}

/**
 * A terminal that exists whether or not a browser looks at it. Browsers only have a position in its
 * recent output, so a slow one does not make anything pile up here.
 */
export class Terminal {
  readonly id: string;
  readonly number: number;
  exitCode: number | null = null;
  private readonly pty: Pty;
  private readonly recent = new Recent(KEPT_OUTPUT);
  private readonly viewers = new Map<Viewer, Position>();
  private paused = false;
  private stall: NodeJS.Timeout | undefined;
  private scheduled = false;

  constructor(id: string, number: number, pty: Pty, onExit: () => void) {
    this.id = id;
    this.number = number;
    this.pty = pty;
    pty.onData((data) => {
      this.recent.add(data);
      this.balance();
      if (this.scheduled) return;
      // Programs often print in tiny pieces. This sends everything that is already there together.
      this.scheduled = true;
      setImmediate(() => {
        this.scheduled = false;
        for (const viewer of this.viewers.keys()) this.pump(viewer);
      });
    });
    pty.onExit(({ exitCode }) => {
      this.exitCode = exitCode;
      clearTimeout(this.stall);
      onExit();
    });
  }

  attach(viewer: Viewer, size: Size, after: number | null) {
    this.resize(size);
    const { start, end, firstLine } = this.recent;
    // A browser that was here before continues where it was. If that is gone, it starts with what is left.
    const from = after !== null && after >= start && after <= end ? after : firstLine;
    this.viewers.set(viewer, { sent: from, shown: from, stalled: false });
    viewer.send({ channel: "terminal", type: "attached", terminal: this.id, live: end });
    this.pump(viewer);
    this.balance();
  }

  detach(viewer: Viewer) {
    if (this.viewers.delete(viewer)) this.balance();
  }

  ack(viewer: Viewer, offset: number) {
    const position = this.viewers.get(viewer);
    if (!position || offset <= position.shown || offset > position.sent) return;
    position.shown = offset;
    position.stalled = false;
    clearTimeout(this.stall);
    this.stall = undefined;
    this.pump(viewer);
    this.balance();
  }

  input(data: string) {
    if (this.exitCode === null) this.pty.write(data);
  }

  /** With several browsers, the last one that asks decides. */
  resize({ cols, rows }: Size) {
    if (this.exitCode !== null) return;
    try {
      this.pty.resize(cols, rows);
    } catch {
      // It has just ended, and node-pty is about to report that.
    }
  }

  close() {
    this.viewers.clear();
    this.balance();
    if (this.exitCode !== null) return;
    this.pty.kill("SIGHUP");
    setTimeout(() => this.exitCode === null && this.pty.kill("SIGKILL"), END_MS).unref();
  }

  /** Sends as much as the browser can take right now. */
  pump(viewer: Viewer) {
    const position = this.viewers.get(viewer);
    if (!position) return;
    while (position.sent < this.recent.end && position.sent - position.shown < OUTPUT_WINDOW && !viewer.isFull()) {
      if (position.sent < this.recent.start) position.sent = position.shown = this.recent.firstLine;
      const data = this.recent.read(position.sent, MAX_OUTPUT);
      viewer.send({ channel: "terminal", type: "output", terminal: this.id, offset: position.sent, data: data.toString("base64") });
      position.sent += data.length;
    }
  }

  /** Stops and continues the program, so that it prints about as fast as the fastest browser can show it. */
  private balance() {
    if (this.exitCode !== null) return;
    const behind = [...this.viewers.values()].filter(({ stalled }) => !stalled).map(({ shown }) => this.recent.end - shown);
    // Without a browser, it runs at full speed and only its last output is kept.
    const fastest = behind.length > 0 ? Math.min(...behind) : 0;
    if (fastest > (this.paused ? RESUME_BYTES : PAUSE_BYTES)) {
      if (!this.paused) this.pty.pause();
      this.paused = true;
      this.stall ??= setTimeout(() => {
        this.stall = undefined;
        for (const position of this.viewers.values()) position.stalled = true;
        this.balance();
      }, STALLED_MS).unref();
    } else if (this.paused) {
      this.paused = false;
      clearTimeout(this.stall);
      this.stall = undefined;
      this.pty.resume();
    }
  }
}
