import { type Readable, Transform } from "node:stream";
import { extract } from "tar-stream";
import { BuildError } from "./errors.ts";

const MAX_FILES = 10_000;
/** Files and folders. */
const MAX_ENTRIES = 20_000;
/** What an archive adds to each entry: its header, a long name and padding. */
const ENTRY_OVERHEAD = 4096;

/** Returns the path relative to the output folder, or throws if it could point outside it. */
export function safePath(name: string): string {
  const path = name.replace(/^(\.\/)+/, "");
  const unsafe =
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /[\0-\x1f\x7f]/.test(path) ||
    path.split("/").some((part) => part === ".." || part === "." || part === "");
  if (unsafe) throw new BuildError(`The output contains an unsafe path: ${JSON.stringify(name)}`);
  return path;
}

/**
 * Reads the output folder as a tar stream and passes on each file. The stream comes from a
 * container that ran untrusted code, so every entry is checked here, outside the container.
 */
export async function readOutput(
  tar: Readable,
  maxBytes: number,
  onFile: (path: string, content: Buffer) => Promise<void>,
): Promise<{ count: number; bytes: number }> {
  const entries = extract();
  // Counts the archive itself as well. It can go on forever without ever containing a file.
  let raw = 0;
  const limited = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      raw += chunk.length;
      if (raw > maxBytes + MAX_ENTRIES * ENTRY_OVERHEAD) done(new BuildError("The output has too many entries"));
      else done(null, chunk);
    },
  });
  // pipe() does not forward errors, and a destroyed source would otherwise hang the loop.
  tar.once("error", (error) => entries.destroy(error));
  limited.once("error", (error) => entries.destroy(error));
  tar.pipe(limited).pipe(entries);

  let count = 0;
  let bytes = 0;
  let seen = 0;
  try {
    for await (const entry of entries) {
      const { name, type, size = 0 } = entry.header;
      seen += 1;
      if (seen > MAX_ENTRIES) throw new BuildError("The output has too many entries");
      if (type === "directory") {
        if (!/^(\.\/)*\.?$/.test(name)) safePath(name.replace(/\/$/, ""));
        entry.resume();
        continue;
      }
      if (type === "symlink" || type === "link") {
        throw new BuildError(`The output contains a symlink, which is not allowed: ${JSON.stringify(name)}`);
      }
      if (type !== "file" && type !== "contiguous-file") {
        throw new BuildError(`The output contains a special file: ${JSON.stringify(name)}`);
      }
      const path = safePath(name);
      count += 1;
      bytes += size;
      // Checked before reading the content, so an oversized file is never held in memory.
      if (bytes > maxBytes) {
        throw new BuildError(`The output is larger than the ${maxBytes / 1024 / 1024} MB limit`);
      }
      if (count > MAX_FILES) throw new BuildError(`The output has more than ${MAX_FILES} files`);

      const chunks: Buffer[] = [];
      for await (const chunk of entry) chunks.push(chunk as Buffer);
      await onFile(path, Buffer.concat(chunks));
    }
  } finally {
    tar.destroy();
  }
  return { count, bytes };
}
