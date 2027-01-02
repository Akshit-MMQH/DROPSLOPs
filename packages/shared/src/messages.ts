// What a browser and the agent in a workspace say to each other, over one WebSocket with three channels.
// The gateway between them checks every message in both directions against these schemas.
import { z } from "zod";
import { MAX_ENTRIES, MAX_FILE_BYTES, MAX_INPUT, MAX_NAMES, MAX_OUTPUT, MAX_TERMINALS } from "./limits.ts";

export * from "./limits.ts";

const count = z.number().int().nonnegative();
const base64 = (bytes: number) => z.base64().max(Math.ceil(bytes / 3) * 4);

/** Chosen by the browser. The answer has the same one. */
const id = count.max(2 ** 31);
/** Relative to the repository, with "/" between names. "" is the repository itself. */
const path = z.string().max(4096).refine((value) => !value.includes("\0"), "must not contain a zero byte");
const name = z.string().min(1).max(1024);

/** Chosen by the agent. */
const terminal = z.string().regex(/^[0-9a-f]{16}$/);
const size = { cols: z.number().int().min(2).max(500), rows: z.number().int().min(1).max(300) };
/** A position in everything that a terminal has ever printed, in bytes. */
const offset = count;

const files = { channel: z.literal("files") };
const terminals = { channel: z.literal("terminal") };
const events = { channel: z.literal("events") };

/** From the browser to the agent. */
export const clientMessage = z.union([
  z.discriminatedUnion("type", [
    z.strictObject({ ...files, type: z.literal("list"), id, path }),
    z.strictObject({ ...files, type: z.literal("read"), id, path }),
    /** Creates missing folders, and replaces a file that exists. */
    z.strictObject({ ...files, type: z.literal("write"), id, path, content: base64(MAX_FILE_BYTES) }),
    /** Fails if there already is something at `to`. */
    z.strictObject({ ...files, type: z.literal("rename"), id, path, to: path }),
    /** Deletes a folder with everything in it. */
    z.strictObject({ ...files, type: z.literal("delete"), id, path }),
    /** Reports changes in a folder as `changed` events. Folders inside it need a watch of their own. */
    z.strictObject({ ...files, type: z.literal("watch"), id, path }),
    z.strictObject({ ...files, type: z.literal("unwatch"), id, path }),
  ]),
  z.discriminatedUnion("type", [
    z.strictObject({ ...terminals, type: z.literal("open"), id, ...size }),
    /** Sends the output from `after` on, or everything that was kept, and then whatever follows. */
    z.strictObject({ ...terminals, type: z.literal("attach"), terminal, ...size, after: offset.nullable() }),
    z.strictObject({ ...terminals, type: z.literal("detach"), terminal }),
    z.strictObject({ ...terminals, type: z.literal("input"), terminal, data: z.string().min(1).max(MAX_INPUT) }),
    z.strictObject({ ...terminals, type: z.literal("resize"), terminal, ...size }),
    /** Everything before `offset` has been shown. */
    z.strictObject({ ...terminals, type: z.literal("ack"), terminal, offset }),
    /** Ends what runs in it, and forgets its output. */
    z.strictObject({ ...terminals, type: z.literal("close"), terminal }),
  ]),
]);

const entry = z.strictObject({
  name,
  /** What it is itself. A link is never followed for this. */
  type: z.enum(["file", "folder", "link", "other"]),
  size: count,
});

export const fileProblems = ["not-found", "exists", "not-allowed", "wrong-type", "too-large", "busy", "failed"] as const;

const terminalInfo = z.strictObject({
  id: terminal,
  /** Counts up, so a terminal keeps its number when others are closed. */
  number: count,
  /** Null while it is running. */
  exitCode: z.number().int().nullable(),
});

/** From the agent to the browser. The agent is not trusted: a workspace can make it send anything. */
export const agentMessage = z.union([
  z.discriminatedUnion("type", [
    z.strictObject({ ...files, type: z.literal("listed"), id, entries: z.array(entry).max(MAX_ENTRIES), truncated: z.boolean() }),
    z.strictObject({ ...files, type: z.literal("content"), id, content: base64(MAX_FILE_BYTES) }),
    z.strictObject({ ...files, type: z.literal("done"), id }),
    z.strictObject({ ...files, type: z.literal("failed"), id, problem: z.enum(fileProblems) }),
  ]),
  z.discriminatedUnion("type", [
    z.strictObject({ ...terminals, type: z.literal("opened"), id, terminal }),
    z.strictObject({ ...terminals, type: z.literal("failed"), id, problem: z.enum(["too-many", "failed"]) }),
    /** Output before `live` was printed before this browser attached. Nothing in it waits for an answer. */
    z.strictObject({ ...terminals, type: z.literal("attached"), terminal, live: offset }),
    /** `offset` is where `data` starts. If that is further than expected, the output in between was skipped. */
    z.strictObject({ ...terminals, type: z.literal("output"), terminal, offset, data: base64(MAX_OUTPUT).min(1) }),
  ]),
  z.discriminatedUnion("type", [
    /** All terminals. Sent first, and then whenever one is opened, ends or is closed. */
    z.strictObject({ ...events, type: z.literal("terminals"), terminals: z.array(terminalInfo).max(MAX_TERMINALS) }),
    /** Something in a watched folder changed. Without `names`, it could be anything. */
    z.strictObject({ ...events, type: z.literal("changed"), path, names: z.array(name).max(MAX_NAMES).nullable() }),
    /** A watched folder no longer exists, so its watch has ended. */
    z.strictObject({ ...events, type: z.literal("gone"), path }),
  ]),
]);

export type ClientMessage = z.infer<typeof clientMessage>;
export type AgentMessage = z.infer<typeof agentMessage>;
export type FileProblem = (typeof fileProblems)[number];
export type TerminalInfo = z.infer<typeof terminalInfo>;

/** Returns null for anything that is not a valid message. */
export function parseMessage<T>(schema: z.ZodType<T>, text: string): T | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return schema.safeParse(value).data ?? null;
}
