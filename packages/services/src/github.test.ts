import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fetchRefs, parseGitHubUrl } from "./github.ts";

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

async function serve(answer: (response: ServerResponse) => void) {
  const server = createServer((_request, response) => answer(response)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    return await fetchRefs({ owner: "a", name: "b", url: `http://127.0.0.1:${port}/a/b` });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const sha = (digit: string) => digit.repeat(40);

test("reads branches from an answer that arrives in pieces", async () => {
  const body =
    "001e# service=git-upload-pack\n0000" +
    `0155${sha("a")} HEAD\0multi_ack symref=HEAD:refs/heads/main object-format=sha1\n` +
    `003f${sha("a")} refs/heads/main\n0044${sha("b")} refs/heads/feature/ü\n003d${sha("c")} refs/tags/v1\n0000`;
  const refs = await serve((response) => {
    const bytes = Buffer.from(body);
    for (let i = 0; i < bytes.length; i += 7) response.write(bytes.subarray(i, i + 7));
    response.end();
  });
  assert.equal(refs?.defaultBranch, "main");
  assert.deepEqual([...refs.branches], [["main", sha("a")], ["feature/ü", sha("b")]]);
});

test("stops reading an endless answer", async () => {
  const block = Buffer.alloc(100_000, "a");
  await assert.rejects(serve((response) => {
    const more = () => {
      while (!response.destroyed && response.write(block));
      if (!response.destroyed) response.once("drain", more);
    };
    more();
  }), /too large/);
});
