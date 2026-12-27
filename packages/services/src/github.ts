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

  const body = await response.text();
  const branches = new Map<string, string>();
  for (const [, sha, branch] of body.matchAll(/([0-9a-f]{40}) refs\/heads\/([^\n\0]+)/g)) {
    if (sha && branch) branches.set(branch, sha);
  }
  return { defaultBranch: /symref=HEAD:refs\/heads\/([^\s\0]+)/.exec(body)?.[1] ?? null, branches };
}
