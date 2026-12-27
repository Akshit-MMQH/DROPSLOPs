import { StringDecoder } from "node:string_decoder";
import { buildLogs, type Db, type DeploymentStage } from "@dropslop/db";

const FLUSH_MS = 500;
const MAX_LINE = 4000;
const MAX_TOTAL = 2_000_000;

type Line = typeof buildLogs.$inferInsert;
type Stream = "stdout" | "stderr" | "system";

/** Saves build output in batches. Output past a fixed limit is dropped, so it cannot fill the database. */
export class BuildLog {
  stage: DeploymentStage = "clone";
  private readonly db: Db;
  private readonly deploymentId: string;
  private pending: Line[] = [];
  private partial = { stdout: "", stderr: "" };
  private decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
  private total = 0;
  private saving: Promise<void> = Promise.resolve();
  private readonly timer: NodeJS.Timeout;

  constructor(db: Db, deploymentId: string) {
    this.db = db;
    this.deploymentId = deploymentId;
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
  }

  readonly write = (stream: "stdout" | "stderr", chunk: Buffer) => {
    if (this.total > MAX_TOTAL) return;
    const lines = (this.partial[stream] + this.decoders[stream].write(chunk)).split("\n");
    const rest = lines.pop() ?? "";
    for (const line of lines) this.add(stream, line);
    // Do not wait forever for the end of an endless line.
    if (rest.length > MAX_LINE) this.add(stream, rest);
    this.partial[stream] = rest.length > MAX_LINE ? "" : rest;
  };

  system(message: string) {
    this.push("system", message);
  }

  /** Saves output that did not end with a line break. Call at the end of each command. */
  endCommand() {
    for (const stream of ["stdout", "stderr"] as const) {
      if (this.partial[stream]) this.add(stream, this.partial[stream]);
      this.partial[stream] = "";
    }
  }

  async close() {
    clearInterval(this.timer);
    this.endCommand();
    await this.flush();
  }

  private add(stream: Stream, line: string) {
    if (this.total > MAX_TOTAL) return;
    this.total += line.length + 1;
    if (this.total > MAX_TOTAL) this.system("Log limit reached. Further output is not shown.");
    else this.push(stream, line);
  }

  private push(stream: Stream, text: string) {
    // Postgres cannot store NUL characters.
    const message = text.replaceAll("\0", "").replace(/\r$/, "").slice(0, MAX_LINE);
    this.pending.push({ deploymentId: this.deploymentId, stage: this.stage, stream, message });
  }

  private flush(): Promise<void> {
    this.saving = this.saving.then(async () => {
      while (this.pending.length > 0) {
        const batch = this.pending.splice(0, 1000);
        try {
          await this.db.insert(buildLogs).values(batch);
        } catch (error) {
          // Losing log lines should not fail the build.
          console.error("could not save build logs:", error instanceof Error ? error.message : error);
        }
      }
    });
    return this.saving;
  }
}
