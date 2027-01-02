import type { AgentMessage } from "@dropslop/shared";
import { OUTPUT_WINDOW } from "@dropslop/shared/limits";

type Output = Extract<AgentMessage, { type: "output" }>;

const SKIPPED = "\x1b[0m\r\n\x1b[2m[ Some output was skipped ]\x1b[0m\r\n";

/**
 * Writes the output of a terminal to the screen, and keeps track of where it is: to confirm what was
 * shown, and to continue from there on another connection.
 */
export class TerminalOutput {
  private readonly write: (data: string | Uint8Array, onShown?: () => void) => void;
  private readonly confirm: (offset: number) => void;
  /** Output before this was printed before this page connected. */
  private live = 0;
  private shown = 0;
  private confirmed = 0;
  /** Where the next output should start. Null before the first one. */
  next: number | null = null;

  constructor(write: TerminalOutput["write"], confirm: (offset: number) => void) {
    this.write = write;
    this.confirm = confirm;
  }

  /**
   * Programs can ask a terminal questions, such as its colors, and it answers as if someone typed it.
   * Nobody waits for answers to old questions any more: they would end up as input in the next program.
   */
  get isReplay() {
    return this.shown < this.live;
  }

  attached(live: number) {
    this.live = live;
    this.confirmed = this.next ?? 0;
  }

  add({ offset, data }: Pick<Output, "offset" | "data">) {
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
    if (this.next !== null && offset > this.next) this.write(SKIPPED);
    this.next = offset + bytes.length;
    // In two parts if it was printed partly before this page connected.
    const old = Math.min(Math.max(this.live - offset, 0), bytes.length);
    if (old > 0) this.write(bytes.subarray(0, old), () => this.show(offset + old));
    if (old < bytes.length) this.write(bytes.subarray(old), () => this.show(offset + bytes.length));
  }

  private show(offset: number) {
    this.shown = offset;
    // Often enough that the agent never has to wait for it, but not for every letter.
    if (offset - this.confirmed < OUTPUT_WINDOW / 4) return;
    this.confirmed = offset;
    this.confirm(offset);
  }
}

/** Splits text into pieces that fit into one message each, but never in the middle of a character. */
export const splitInput = (text: string, max: number): string[] => text.match(new RegExp(`[\\s\\S]{1,${Math.floor(max / 2)}}`, "gu")) ?? [];
