// The only way out of the build network. Tunnels HTTPS to public addresses and refuses
// private ones, so build code cannot reach this machine, its containers or the local network.
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect, isIPv4 } from "node:net";

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
]) {
  blocked.addSubnet(address, prefix, "ipv4");
}

const server = createServer((_request, response) => response.writeHead(405).end());

server.on("connect", async (request, client, head) => {
  client.on("error", () => client.destroy());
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

server.listen(3128);
process.on("SIGTERM", () => process.exit(0));
