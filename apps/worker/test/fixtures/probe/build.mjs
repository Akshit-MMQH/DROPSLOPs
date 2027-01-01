// Records what build code can do, so the test can check the sandbox from the inside.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";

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
    const socket = connect(3128, new URL(process.env.HTTPS_PROXY).hostname, () => socket.write(`CONNECT ${target} HTTP/1.1\r\n\r\n`));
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
    azure: await proxyAnswer("168.63.129.16:443"),
    decimal: await proxyAnswer("2130706433:443"),
    short: await proxyAnswer("127.1:443"),
    ipv6: await proxyAnswer("[::1]:443"),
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
// The test runs a program on the host that listens on every address. Without isolation it is reachable
// at the first address of this network.
const own = Object.values(networkInterfaces()).flat().find((address) => !address.internal && address.family === "IPv4");
const mask = own.netmask.split(".").map(Number);
const start = own.address.split(".").map((part, i) => part & mask[i]);
for (const last of [1, 2, 3, 4, 5, 6, 7, 8]) {
  if (await canConnect([...start.slice(0, 3), start[3] + last].join("."), 18099)) report.reachable.push("a program on the host");
}
report.routes = read("/proc/net/route").split("\n").slice(1).filter((line) => line.split("\t")[1] === "00000000").length;
report.dns = await lookup("example.com").then(() => true, () => false);
mkdirSync("dist");
writeFileSync("dist/index.html", "<h1>Probe</h1>");
writeFileSync("dist/report.json", JSON.stringify(report));
