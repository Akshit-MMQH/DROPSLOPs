// The only way out for builds and workspaces. Tunnels HTTPS to public addresses and refuses private
// ones, so their code cannot reach this machine, its containers or the local network.
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect, isIPv4 } from "node:net";

// Enough for any package manager. Build code must not be able to use up this machine's connections.
const MAX_CONNECTIONS = 256;
/** Workspaces run at the same time. One of them must not take every connection from the others. */
const MAX_PER_CLIENT = Number(process.env.PROXY_MAX_PER_CLIENT ?? MAX_CONNECTIONS);
/** Also ends connections that have died without a word. A package manager then simply tries again. */
const IDLE_MS = 60_000;

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["168.63.129.16", 32], // Azure's own services for its virtual machines
  ["169.254.0.0", 16], // Includes the metadata service of most clouds
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
]) {
  blocked.addSubnet(address, prefix, "ipv4");
}

const server = createServer((_request, response) => response.writeHead(405).end());
server.maxConnections = MAX_CONNECTIONS;
server.headersTimeout = 10_000;
server.setTimeout(IDLE_MS);

const perClient = new Map();
server.on("connection", (socket) => {
  const client = socket.remoteAddress;
  const open = (perClient.get(client) ?? 0) + 1;
  if (open > MAX_PER_CLIENT) return socket.destroy();
  perClient.set(client, open);
  socket.once("close", () => {
    const left = perClient.get(client) - 1;
    if (left > 0) perClient.set(client, left);
    else perClient.delete(client);
  });
});

server.on("connect", async (request, client, head) => {
  client.on("error", () => client.destroy());
  client.setTimeout(IDLE_MS, () => client.destroy());
  const refuse = (status) => client.end(`HTTP/1.1 ${status}\r\n\r\n`);

  const match = /^([a-z0-9.-]+):443$/i.exec(request.url ?? "");
  if (!match) return refuse("403 Forbidden");
  try {
    // Connect to the address that was checked, so a second lookup cannot return another one.
    const { address } = await lookup(match[1], { family: 4 });
    if (!isIPv4(address) || blocked.check(address, "ipv4")) return refuse("403 Forbidden");

    const upstream = connect(443, address, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    upstream.on("close", () => client.destroy());
    client.on("close", () => upstream.destroy());
  } catch {
    refuse("502 Bad Gateway");
  }
});

server.listen(Number(process.env.PROXY_PORT ?? 3128));
process.on("SIGTERM", () => process.exit(0));
