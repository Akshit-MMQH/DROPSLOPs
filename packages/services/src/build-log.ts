import { StringDecoder } from "node:string_decoder";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { buildLogs, type Db, type DeploymentStage } from "@dropslop/db";
import type { Redis } from "ioredis";
import { type LogLine, publishLines, toRow } from "./log-stream.ts";
import { createRedactor } from "./redact.ts";

const PUBLISH_MS = 100;
const SAVE_MS = 1000;
const SAVE_BATCH = 1000;
const SAVE_ATTEMPTS_AT_CLOSE = 10;
const MAX_LINE = 4000;
/** Read past the end of a long line, so that a secret crossing the cut is still recognised. */
const LINE_LOOKAHEAD = 1000;
/** Twice, because masking can make the text shorter. */
const MAX_INPUT = MAX_LINE + 2 * LINE_LOOKAHEAD;

export interface LogLimits {
  /** Counted as the build printed them, before anything is removed or masked. */
  characters: number;
  lines: number;
  /** Time spent on masking. Output made to be slow to search must not hold up other people's builds. */
  milliseconds: number;
}
const DEFAULT_LIMITS: LogLimits = { characters: 2_000_000, lines: 50_000, milliseconds: 5000 };

type Output = "stdout" | "stderr";

/**
 * The log of one build. Numbers each line, removes secrets, publishes it to Redis for live readers
 * and saves it to Postgres in batches. Output past the limits is dropped.
 */
export class BuildLog {
  stage: DeploymentStage = "clone";
  private readonly db: Db;
  private readonly redis: Redis;
  private readonly deploymentId: string;
  private readonly redact: (text: string, cut?: boolean) => string;
  private readonly limits: LogLimits;

  private seq = 0;
  private characters = 0;
  private milliseconds = 0;
  private full = false;
  private readonly outputs = {
    stdout: { decoder: new StringDecoder("utf8"), line: "", skipping: false },
    stderr: { decoder: new StringDecoder("utf8"), line: "", skipping: false },
  };

  private unpublished: LogLine[] = [];
  private unsaved: LogLine[] = [];
  private publishing: Promise<void> = Promise.resolve();
  private saving: Promise<void> = Promise.resolve();
  private readonly timers: NodeJS.Timeout[];

  constructor(options: {
    db: Db;
    redis: Redis;
    deploymentId: string;
    /** Values that must never appear in the log. */
    secrets?: readonly string[];
    limits?: Partial<LogLimits>;
  }) {
    this.db = options.db;
    this.redis = options.redis;
    this.deploymentId = options.deploymentId;
    this.redact = createRedactor(options.secrets ?? []);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.timers = [
      setInterval(() => void this.publish(), PUBLISH_MS),
      setInterval(() => void this.save(), SAVE_MS),
    ];
  }

  /** Adds command output, which may start or end in the middle of a line. */
  readonly write = (stream: Output, chunk: Buffer) => {
    if (this.full) return;
    const output = this.outputs[stream];
    const parts = output.decoder.write(chunk).split("\n");
    parts.forEach((part, index) => {
      if (!output.skipping) output.line += part;
      if (index < parts.length - 1) {
        if (!output.skipping) this.addOutput(stream, output.line);
        output.line = "";
        output.skipping = false;
      } else if (output.line.length > MAX_INPUT) {
        // Do not wait for the end of an endless line. The rest of it is skipped.
        this.addOutput(stream, output.line);
        output.line = "";
        output.skipping = true;
      }
    });
  };

  /** Adds a message of our own. These are always kept, even when the log is full. */
  system(message: string) {
    this.add("system", this.clean(message).slice(0, MAX_LINE));
  }

  /** Adds output that did not end with a line break. Call at the end of each command. */
  endCommand() {
    for (const stream of ["stdout", "stderr"] as const) {
      const output = this.outputs[stream];
      if (output.line) this.addOutput(stream, output.line);
      output.line = "";
      output.skipping = false;
    }
  }

  /** Saves what is left. Retries for a while if Postgres is unavailable. */
  async close() {
    for (const timer of this.timers) clearInterval(timer);
    this.endCommand();
    void this.publish();
    for (let attempt = 1; ; attempt++) {
      await this.save();
      if (this.unsaved.length === 0) break;
      if (attempt === SAVE_ATTEMPTS_AT_CLOSE) {
        throw new Error(`${this.unsaved.length} log lines could not be saved`);
      }
      await sleep(1000);
    }
  }

  private clean(text: string, cut = false): string {
    // Postgres cannot store NUL characters.
    return this.redact(stripVTControlCharacters(text).replaceAll("\0", "").replace(/\r$/, ""), cut);
  }

  private addOutput(stream: Output, line: string) {
    if (this.full) return;
    const started = performance.now();
    const input = line.slice(0, MAX_INPUT);
    const cut = input.length < line.length;
    let message = this.clean(input, cut);
    this.milliseconds += performance.now() - started;
    if (cut || message.length > MAX_LINE) {
      // The end may hold the first part of a cut-off secret, so it is never shown.
      const end = Math.max(0, Math.min(MAX_LINE, message.length - LINE_LOOKAHEAD));
      message = `${message.slice(0, end)}… [line shortened]`;
    }
    this.characters += input.length;
    if (
      this.characters > this.limits.characters ||
      this.seq >= this.limits.lines ||
      this.milliseconds > this.limits.milliseconds
    ) {
      this.full = true;
      this.system("Log limit reached. Further output is not shown.");
      return;
    }
    this.add(stream, message);
  }

  private add(stream: LogLine["stream"], message: string) {
    this.seq += 1;
    const time = new Date().toISOString();
    const line: LogLine = { seq: this.seq, time, stage: this.stage, stream, message };
    this.unpublished.push(line);
    this.unsaved.push(line);
  }

  /** Best effort. Readers get lines that are missing in Redis from Postgres. */
  private publish(): Promise<void> {
    this.publishing = this.publishing.then(async () => {
      const lines = this.unpublished.splice(0);
      if (lines.length === 0 || this.redis.status !== "ready") return;
      try {
        await publishLines(this.redis, this.deploymentId, lines);
      } catch (error) {
        console.error("could not publish build log:", messageOf(error));
      }
    });
    return this.publishing;
  }

  private save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      while (this.unsaved.length > 0) {
        const batch = this.unsaved.slice(0, SAVE_BATCH);
        try {
          await this.db
            .insert(buildLogs)
            .values(batch.map((line) => toRow(this.deploymentId, line)))
            // An earlier attempt may have succeeded without us hearing back.
            .onConflictDoNothing();
        } catch (error) {
          // The lines stay in the list, so the next save tries them again.
          console.error("could not save build log:", messageOf(error));
          return;
        }
        this.unsaved.splice(0, batch.length);
      }
    });
    return this.saving;
  }
}

function messageOf(error: unknown): string {
  // Drizzle's own message repeats the whole query, including every log line.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}
