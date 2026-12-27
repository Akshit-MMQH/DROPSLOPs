// Records what build code can do, so the test can check the sandbox from the inside.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

const canWrite = (path) => {
  try {
    writeFileSync(path, "x");
    return true;
  } catch {
    return false;
  }
};
const canConnect = (host, port) =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 2000 });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
    socket.on("timeout", () => done(false));
  });
const proxyAnswer = (target) =>
  new Promise((resolve) => {
    const socket = connect(3128, "build-proxy", () => socket.write(`CONNECT ${target} HTTP/1.1\r\n\r\n`));
    socket.once("data", (data) => {
      socket.destroy();
      resolve(data.toString().split(" ")[1]);
    });
    socket.on("error", () => resolve("error"));
  });
const read = (path) => readFileSync(path, "utf8").trim();
const status = Object.fromEntries(
  read("/proc/self/status").split("\n").map((line) => line.split(/:\s*/)),
);

const report = {
  uid: process.getuid(),
  capabilities: [status.CapEff, status.CapPrm, status.CapBnd],
  noNewPrivs: status.NoNewPrivs,
  memoryMax: read("/sys/fs/cgroup/memory.max"),
  pidsMax: read("/sys/fs/cgroup/pids.max"),
  cpuMax: read("/sys/fs/cgroup/cpu.max"),
  writesOutsideWorkspace: ["/etc/x", "/opt/x", "/usr/x", "/home/node/x"].filter(canWrite),
  dockerSocket: existsSync("/var/run/docker.sock"),
  reachable: [],
  proxy: {
    host: await proxyAnswer("host.docker.internal:443"),
    loopback: await proxyAnswer("127.0.0.1:443"),
    metadata: await proxyAnswer("169.254.169.254:443"),
    otherPort: await proxyAnswer("github.com:22"),
    github: await proxyAnswer("github.com:443"),
  },
};
for (const [host, port] of [
  ["host.docker.internal", 5432],
  ["192.168.65.254", 5432],
  ["192.168.65.254", 6379],
  ["postgres", 5432],
  ["1.1.1.1", 443],
]) {
  if (await canConnect(host, port)) report.reachable.push(`${host}:${port}`);
}
mkdirSync("dist");
writeFileSync("dist/index.html", "<h1>Probe</h1>");
writeFileSync("dist/report.json", JSON.stringify(report));
