export interface GitHubRepo {
  owner: string;
  name: string;
  /** Normalised: lowercase, without ".git" or a trailing slash. */
  url: string;
}

// Matched against the raw string rather than a parsed URL, so credentials, ports, queries,
// encoded characters and look-alike hosts are all rejected.
const REPO_URL =
  /^https:\/\/github\.com\/([a-z0-9](?:-?[a-z0-9]){0,38})\/([a-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;

export function parseGitHubUrl(input: string): GitHubRepo | null {
  const match = REPO_URL.exec(input);
  if (!match?.[1] || !match[2]) return null;
  // GitHub names are case-insensitive.
  const owner = match[1].toLowerCase();
  const name = match[2].toLowerCase();
  if (name === "." || name === ".." || name === ".git") return null;
  return { owner, name, url: `https://github.com/${owner}/${name}` };
}

export interface RemoteRefs {
  defaultBranch: string | null;
  branches: Map<string, string>;
}

// GitHub decides how long its answer is: some repositories have hundreds of thousands of refs.
const MAX_ANSWER_BYTES = 64 * 1024 * 1024;
const MAX_LINE = 10_000;
const MAX_BRANCHES = 20_000;

/**
 * Lists the branches of a public repository. Uses plain HTTP with no credentials, so a private
 * repository is never readable, even if this machine's git is signed in. Returns null if the
 * repository does not exist or is private.
 */
export async function fetchRefs(repo: GitHubRepo): Promise<RemoteRefs | null> {
  const response = await fetch(`${repo.url}.git/info/refs?service=git-upload-pack`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status}`);

  const branches = new Map<string, string>();
  let defaultBranch: string | null = null;
  const readLine = (line: string) => {
    const [, sha, branch] = /([0-9a-f]{40}) refs\/heads\/([^\0]+)/.exec(line) ?? [];
    if (sha && branch && branches.size < MAX_BRANCHES) branches.set(branch, sha);
    defaultBranch ??= /symref=HEAD:refs\/heads\/([^\s\0]+)/.exec(line)?.[1] ?? null;
  };

  // One line at a time, so that the answer is never in memory as a whole.
  const decoder = new TextDecoder();
  let bytes = 0;
  let rest = "";
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    if (bytes > MAX_ANSWER_BYTES || rest.length > MAX_LINE) throw new Error("GitHub's answer is too large");
    lines.forEach(readLine);
  }
  readLine(rest);
  return { defaultBranch, branches };
}
