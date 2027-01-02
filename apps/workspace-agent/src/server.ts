import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { MAX_MESSAGE_BYTES } from "@dropslop/shared";
import { spawn } from "node-pty";
import { type WebSocket, WebSocketServer } from "ws";
import { Client } from "./client.ts";
import { Files } from "./files.ts";
import type { Pty } from "./terminal.ts";
import { Terminals } from "./terminals.ts";

const MAX_CLIENTS = 32;
/** The gateway sends a ping more often than this. */
const SILENCE_MS = 90_000;

/** Serves the files below `root`, which must be an absolute path without links, and terminals that start there. */
export async function startAgent({ root, port }: { root: string; port: number }) {
  const files = new Files(root);
  const clients = new Set<Client>();
  const terminals = new Terminals(
    ({ cols, rows }) => {
      const env = { ...process.env, LANG: "C.UTF-8", SHELL: "/bin/bash", COLORTERM: "truecolor" };
      // Without an encoding, it gives the bytes as they are. Its types do not know that.
      return spawn("bash", [], { name: "xterm-256color", cols, rows, cwd: root, env, encoding: null }) as unknown as Pty;
    },
    () => {
      for (const client of clients) client.sendTerminals();
    },
  );

  // Whoever connects is asked nothing. Only the gateway can, and programs in this workspace, which can
  // do everything that the agent can do anyway.
  const server = new WebSocketServer({ port, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
  server.on("connection", (socket: WebSocket) => {
    socket.on("error", () => {}); // It closes after this
    if (clients.size >= MAX_CLIENTS) return socket.close(1013, "Too many connections");
    const client = new Client(socket, files, terminals);
    clients.add(client);

    const silence = setTimeout(() => socket.terminate(), SILENCE_MS);
    socket.on("ping", () => silence.refresh());
    socket.on("message", () => silence.refresh());
    socket.once("close", () => {
      clearTimeout(silence);
      clients.delete(client);
    });
  });
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      for (const { id } of terminals.list()) terminals.close(id);
      for (const socket of server.clients) socket.terminate();
      server.close();
      await once(server, "close");
    },
  };
}
