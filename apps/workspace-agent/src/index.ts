// Runs inside every workspace container, next to code from the repository and as the same user. That
// code can stop it, replace it and read its memory, so it knows no secrets, and nobody trusts what it says.
import { startAgent } from "./server.ts";

/** docker/builder/relay.mjs connects to this port. */
const PORT = 39100;

await startAgent({ root: "/workspace/repo", port: PORT });
