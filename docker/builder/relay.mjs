// Connects the workspace gateway on this machine with the agent in each workspace. Workspaces have no
// open ports, but this container is on the network of each of them. Runs next to proxy.mjs.
import { createHash, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect } from "node:net";
import { networkInterfaces } from "node:os";

const PORT = 3129;
/** See apps/workspace-agent/src/index.ts. */
const AGENT_PORT = 39100;
const CONNECT_MS = 5000;
/** A name that only exists on the network that this machine uses to get here. No workspace is on it. */
const ENTRANCE = "workspace-relay";
/** Everything that the agent gets from the gateway's request. The token is not part of it. */
const PASSED_ON = ["connection", "upgrade", "sec-websocket-key", "sec-websocket-version"];

const token = process.env.RELAY_TOKEN ?? "";
if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("RELAY_TOKEN must be 32 random bytes in hexadecimal. `pnpm dev` creates it.");

const hash = (text) => createHash("sha256").update(text).digest();
const expected = hash(`Bearer ${token}`);
const isGateway = ({ headers }) => timingSafeEqual(hash(headers.authorization ?? ""), expected);

/** Docker asks outside about names that it does not know. Whatever comes back from there is no workspace. */
function isOnOwnNetwork(address) {
  const own = new BlockList();
  for (const { family, address, cidr } of Object.values(networkInterfaces()).flat()) {
    if (family === "IPv4" && cidr) own.addSubnet(address, Number(cidr.split("/")[1]), "ipv4");
  }
  return own.check(address, "ipv4");
}

const server = createServer((request, response) => response.writeHead(isGateway(request) ? 204 : 401).end());
server.maxConnections = 512;
server.headersTimeout = 10_000;

server.on("upgrade", async (request, gateway, head) => {
  gateway.on("error", () => gateway.destroy());
  const refuse = (status) => gateway.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  if (!isGateway(request)) return refuse("401 Unauthorized");
  const id = /^\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(request.url ?? "")?.[1];
  if (!id) return refuse("404 Not Found");
  try {
    const { address } = await lookup(`dropslop-workspace-${id}`, { family: 4 });
    if (!isOnOwnNetwork(address)) return refuse("502 Bad Gateway");

    const agent = connect({ host: address, port: AGENT_PORT, noDelay: true });
    const timer = setTimeout(() => agent.destroy(new Error("timed out")), CONNECT_MS);
    let connected = false;
    agent.once("connect", () => {
      connected = true;
      clearTimeout(timer);
      const headers = PASSED_ON.map((name) => `${name}: ${request.headers[name] ?? ""}\r\n`).join("");
      agent.write(`GET / HTTP/1.1\r\nhost: agent\r\n${headers}\r\n`);
      agent.write(head);
      gateway.setNoDelay(true);
      // Neither side is read faster than the other one takes it, so nothing piles up here.
      agent.pipe(gateway).pipe(agent);
    });
    agent.on("error", () => (connected ? gateway.destroy() : refuse("502 Bad Gateway")));
    agent.on("close", () => {
      clearTimeout(timer);
      if (connected) gateway.destroy();
    });
    gateway.on("close", () => agent.destroy());
  } catch {
    refuse("502 Bad Gateway"); // It is not running
  }
});

server.listen(PORT, (await lookup(ENTRANCE, { family: 4 })).address);
