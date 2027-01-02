import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BUILDER_IMAGE, docker, isolate, removeContainers } from "@dropslop/containers";

const ROOT = new URL("../../../", import.meta.url);
const pathOf = (path: string) => fileURLToPath(new URL(path, ROOT));
const SOURCES = ["apps/workspace-agent/src", "packages/shared/src"];

// The agent only works on Linux, so these run in a container that is locked down like a workspace. They
// use the code as it is now, and only the packages from the image.
describe("the agent in a workspace", { concurrency: 2 }, () => {
  for (const file of ["files", "terminals"]) {
    it(`${file}: everything in test/inside/${file}.test.ts`, async () => {
      const name = `dropslop-test-agent-${file}`;
      await removeContainers([name]);
      const mounts = [...SOURCES, "apps/workspace-agent/test"].map(
        (path) => `--mount=type=bind,source=${pathOf(path)},target=/opt/dropslop/${path},readonly`,
      );
      const run = [
        "run", "--rm", `--name=${name}`,
        ...isolate({ network: "none", proxy: "none", cpus: 2, memoryMb: 512 }),
        "--tmpfs=/workspace:rw,nosuid,nodev,uid=1000,gid=1000,mode=0700,size=128m",
        ...mounts, BUILDER_IMAGE,
        // Always succeeds, because the results would be lost otherwise.
        "sh", "-c", `node --test --test-reporter=spec /opt/dropslop/apps/workspace-agent/test/inside/${file}.test.ts; echo "exit code $?"`,
      ];
      const output = await docker(run, AbortSignal.timeout(100_000)).finally(() => removeContainers([name]));
      assert.ok(/pass [1-9]/.test(output) && output.endsWith("exit code 0"), output);
    });
  }
});

it("is in the image as it is here", async () => {
  // Otherwise, the number of the image has to be raised. See docker/builder/Dockerfile.
  const hash = (text: string) => createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex");
  const here = SOURCES.flatMap((folder) =>
    readdirSync(pathOf(folder))
      .filter((name) => !name.endsWith(".test.ts"))
      .map((name) => [`${folder}/${name}`, hash(readFileSync(pathOf(`${folder}/${name}`), "utf8"))]),
  );
  const script = `
    const { readdirSync, readFileSync } = require("node:fs");
    const files = ${JSON.stringify(SOURCES)}.flatMap((folder) => readdirSync(folder).map((name) => folder + "/" + name));
    console.log(JSON.stringify(files.map((path) => [path, readFileSync(path, "utf8")])));`;
  const output = await docker(["run", "--rm", "--network=none", "--workdir=/opt/dropslop", BUILDER_IMAGE, "node", "-e", script]);
  const there = (JSON.parse(output) as [string, string][]).map(([path, text]) => [path, hash(text)]);
  assert.deepEqual(Object.fromEntries(there), Object.fromEntries(here));
});
