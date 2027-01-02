import { randomBytes } from "node:crypto";
import { constants, type FSWatcher, watch } from "node:fs";
import { type FileHandle, lstat, mkdir, open, opendir, readlink, realpath, rename, rm } from "node:fs/promises";
import { type AgentMessage, type FileProblem, MAX_ENTRIES, MAX_FILE_BYTES, MAX_NAMES } from "@dropslop/shared";

type Entry = Extract<AgentMessage, { type: "listed" }>["entries"][number];

const { O_CREAT, O_DIRECTORY, O_EXCL, O_NOCTTY, O_NONBLOCK, O_RDONLY, O_WRONLY } = constants;
/** Leaves room for the largest message. Names can be much longer in JSON than they are on disk. */
const MAX_LIST_BYTES = 2 * 1024 * 1024;
const TEMPORARY = ".dropslop-";
/** Changes within this time are reported together. */
const COLLECT_MS = 100;

const PROBLEMS: Record<string, FileProblem> = {
  ENOENT: "not-found",
  EEXIST: "exists",
  ENOTEMPTY: "exists",
  ENOTDIR: "wrong-type",
  EISDIR: "wrong-type",
  ENXIO: "wrong-type", // A socket
  EACCES: "not-allowed",
  EPERM: "not-allowed",
  ELOOP: "not-allowed",
  EINVAL: "not-allowed", // Moving a folder into itself
  ENAMETOOLONG: "not-allowed",
};

export class FileError extends Error {
  readonly problem: FileProblem;

  constructor(problem: FileProblem) {
    super(problem);
    this.problem = problem;
  }
}

export const problemOf = (error: unknown): FileProblem =>
  error instanceof FileError ? error.problem : (PROBLEMS[(error as NodeJS.ErrnoException)?.code ?? ""] ?? "failed");

/** A path as names. Only the one normal way to write a path is accepted, so nothing here has to be cleaned up. */
function split(path: string): string[] {
  if (path === "") return [];
  const names = path.split("/");
  if (names.some((name) => name === "" || name === "." || name === "..")) throw new FileError("not-allowed");
  return names;
}

/** The same, for what has to be something inside the root. */
function splitInside(path: string): { parents: string[]; name: string } {
  const parents = split(path);
  const name = parents.pop();
  if (name === undefined) throw new FileError("not-allowed");
  return { parents, name };
}

/** What an open file or folder is called now, whatever links led to it. */
const realPath = (handle: FileHandle) => readlink(`/proc/self/fd/${handle.fd}`);

/**
 * The files below one folder. Links are followed as long as they stay inside. To be sure, a file or
 * folder is opened first and then asked where it really is, because a path can change after a check.
 */
export class Files {
  private readonly root: string;

  /** An absolute path without links. */
  constructor(root: string) {
    this.root = root;
  }

  async list(path: string): Promise<{ entries: Entry[]; truncated: boolean }> {
    return this.inFolder(split(path), async (at) => {
      const entries: Entry[] = [];
      let bytes = 0;
      for await (const { name } of await opendir(at("."))) {
        const stats = await lstat(at(name)).catch(() => null);
        if (!stats) continue; // Deleted just now
        const type = stats.isFile() ? "file" : stats.isDirectory() ? "folder" : stats.isSymbolicLink() ? "link" : "other";
        const entry: Entry = { name, type, size: stats.size };
        bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
        if (entries.length === MAX_ENTRIES || bytes > MAX_LIST_BYTES) return { entries, truncated: true };
        entries.push(entry);
      }
      return { entries, truncated: false };
    });
  }

  async read(path: string): Promise<Buffer> {
    const { parents, name } = splitInside(path);
    return this.inFolder(parents, async (at) => {
      // Without O_NONBLOCK, a named pipe would block until someone writes to it.
      const file = await open(at(name), O_RDONLY | O_NONBLOCK | O_NOCTTY);
      try {
        this.check(await realPath(file));
        const stats = await file.stat();
        if (!stats.isFile()) throw new FileError("wrong-type");
        if (stats.size > MAX_FILE_BYTES) throw new FileError("too-large");

        // It may be growing. One more byte than allowed shows that it has become too large.
        const buffer = Buffer.alloc(Math.min(stats.size + 65_536, MAX_FILE_BYTES + 1));
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await file.read(buffer, length, buffer.length - length);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > MAX_FILE_BYTES) throw new FileError("too-large");
        return buffer.subarray(0, length);
      } finally {
        await file.close();
      }
    });
  }

  /** Programs never see half of a file, because it is complete before it gets its name. */
  async write(path: string, content: Buffer): Promise<void> {
    const { parents, name } = splitInside(path);
    const link = await this.inFolder(parents, async (at) => {
      const existing = await lstat(at(name)).catch(ignoreMissing);
      // The file it leads to gets the new content, and the link stays. Nothing is created through a broken link.
      if (existing?.isSymbolicLink()) return (await realpath(at(name)).catch(() => null)) ?? "";
      if (existing && !existing.isFile()) throw new FileError("wrong-type");

      const temporary = at(`${TEMPORARY}${randomBytes(8).toString("hex")}`);
      try {
        const file = await open(temporary, O_WRONLY | O_CREAT | O_EXCL, 0o666);
        try {
          await file.writeFile(content);
          if (existing) await file.chmod(existing.mode & 0o777);
        } finally {
          await file.close();
        }
        await rename(temporary, at(name));
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      return null;
    }, { create: true });
    if (link === null) return;
    this.check(link);
    await this.write(link.slice(this.root.length + 1), content);
  }

  /** For a link, this renames the link itself. */
  async rename(path: string, to: string): Promise<void> {
    const from = splitInside(path);
    const target = splitInside(to);
    await this.inFolder(from.parents, (atFrom) =>
      this.inFolder(target.parents, async (atTarget) => {
        if (await lstat(atTarget(target.name)).catch(ignoreMissing)) throw new FileError("exists");
        await rename(atFrom(from.name), atTarget(target.name));
      }),
    );
  }

  /** For a link, this deletes the link itself. */
  async delete(path: string): Promise<void> {
    const { parents, name } = splitInside(path);
    await this.inFolder(parents, (at) => rm(at(name), { recursive: true }));
  }

  /** Calls back after changes in a folder, until the returned function is called or the folder is gone. */
  async watch(path: string, onChange: (change: { names: string[] | null } | "gone") => void): Promise<() => void> {
    const names = split(path);
    const identify = () =>
      this.inFolder(names, async (_at, folder) => {
        const { dev, ino } = await folder.stat();
        return { id: `${dev}:${ino}`, real: await realPath(folder) };
      });
    const { id, real } = await identify();

    let changed: Set<string> | null = new Set();
    let timer: NodeJS.Timeout | undefined;
    let watcher: FSWatcher | undefined;
    const stop = () => {
      clearTimeout(timer);
      watcher?.close();
      watcher = undefined;
    };
    const report = async () => {
      const now = await identify().catch(() => null);
      if (!watcher) return; // Stopped in the meantime
      timer = undefined;
      const seen = changed;
      changed = new Set();
      if (now?.id !== id) {
        stop();
        return onChange("gone");
      }
      if (seen === null || seen.size > 0) onChange({ names: seen && [...seen] });
    };
    watcher = watch(real, (_event, name) => {
      if (name?.startsWith(TEMPORARY)) return;
      if (name === null || (changed && changed.size >= MAX_NAMES)) changed = null;
      else changed?.add(name);
      timer ??= setTimeout(report, COLLECT_MS);
    });
    watcher.on("error", () => {
      if (!watcher) return;
      stop();
      onChange("gone");
    });
    return stop;
  }

  private check(real: string) {
    if (real !== this.root && !real.startsWith(`${this.root}/`)) throw new FileError("not-allowed");
  }

  /**
   * Opens a folder and hands over a function that gives paths in it. They stay in that folder, even if
   * it is moved or replaced by a link.
   */
  private async inFolder<T>(
    names: string[],
    use: (at: (name: string) => string, folder: FileHandle) => Promise<T>,
    { create = false } = {},
  ): Promise<T> {
    const path = [this.root, ...names].join("/");
    const flags = O_RDONLY | O_DIRECTORY | O_NONBLOCK;
    const folder = await open(path, flags).catch(async (error) => {
      const name = names.at(-1);
      if (!create || name === undefined || problemOf(error) !== "not-found") throw error;
      await this.inFolder(names.slice(0, -1), (at) => mkdir(at(name)).catch(ignoreExisting), { create });
      return open(path, flags);
    });
    try {
      this.check(await realPath(folder));
      return await use((name) => `/proc/self/fd/${folder.fd}/${name}`, folder);
    } finally {
      await folder.close();
    }
  }
}

function ignoreMissing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

function ignoreExisting(error: NodeJS.ErrnoException) {
  if (error.code !== "EEXIST") throw error;
}
