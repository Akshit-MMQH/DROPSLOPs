import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGitHubUrl } from "./github.ts";

test("accepts and normalises GitHub HTTPS URLs", () => {
  for (const url of ["https://github.com/Owner/My.Repo", "https://github.com/owner/my.repo.git", "https://github.com/owner/my.repo/"]) {
    assert.equal(parseGitHubUrl(url)?.url, "https://github.com/owner/my.repo");
  }
});

test("rejects everything else", () => {
  for (const url of [
    "", "http://github.com/a/b", "git@github.com:a/b.git", "ssh://git@github.com/a/b", "file:///etc",
    "https://gitlab.com/a/b", "https://github.com.evil.com/a/b", "https://evil.com/github.com/a/b",
    "https://user:pass@github.com/a/b", "https://github.com@evil.com/a/b", "https://github.com:8443/a/b",
    "https://www.github.com/a/b", "https://github.com/a", "https://github.com/a/b/tree/main",
    "https://github.com/a/b?x=1", "https://github.com/a/b#x", "https://github.com/a/..", "https://github.com/../b",
    "https://github.com/a/.git", "https://github.com/a/%2e%2e", "https://github.com/-a/b",
    "https://github.com/a/b --upload-pack=x", "https://github.com/a/b\n", " https://github.com/a/b", "https://github.com/a\\b/c",
  ]) {
    assert.equal(parseGitHubUrl(url), null, JSON.stringify(url));
  }
});
