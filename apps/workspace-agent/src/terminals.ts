import { randomBytes } from "node:crypto";
import { MAX_TERMINALS, type TerminalInfo } from "@dropslop/shared";
import { type Pty, type Size, Terminal } from "./terminal.ts";

/** All terminals of a workspace. They do not belong to the browser that opened them. */
export class Terminals {
  private readonly all = new Map<string, Terminal>();
  private readonly start: (size: Size) => Pty;
  private readonly onChange: () => void;
  private count = 0;

  /** `onChange` is called when a terminal is opened, ends or is closed. */
  constructor(start: (size: Size) => Pty, onChange: () => void) {
    this.start = start;
    this.onChange = onChange;
  }

  /** Returns null if there are too many. Throws if it cannot be started. */
  open(size: Size): Terminal | null {
    if (this.all.size >= MAX_TERMINALS) return null;
    const terminal = new Terminal(randomBytes(8).toString("hex"), this.count + 1, this.start(size), () => this.onChange());
    this.count += 1;
    this.all.set(terminal.id, terminal);
    this.onChange();
    return terminal;
  }

  get(id: string): Terminal | undefined {
    return this.all.get(id);
  }

  close(id: string) {
    const terminal = this.all.get(id);
    if (!terminal) return;
    this.all.delete(id);
    terminal.close();
    this.onChange();
  }

  list(): TerminalInfo[] {
    return [...this.all.values()].map(({ id, number, exitCode }) => ({ id, number, exitCode }));
  }

  [Symbol.iterator]() {
    return this.all.values();
  }
}
