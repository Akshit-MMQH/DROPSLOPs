// Separate from the messages, so that the dashboard can use these without loading zod in the browser.

/** The largest file that can be read or written. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** A file of that size in base64, and some room for the rest of the message. */
export const MAX_MESSAGE_BYTES = 3 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
export const MAX_WATCHES = 100;
/** In one `changed` message. */
export const MAX_NAMES = 100;

/** For each workspace, including those that have ended but are still open. */
export const MAX_TERMINALS = 8;
/** How many characters one `input` message can have. Longer text takes several. */
export const MAX_INPUT = 16 * 1024;
/** How many bytes of output one `output` message can have. */
export const MAX_OUTPUT = 32 * 1024;
/** How much output is sent before the browser has to confirm that it has shown some of it. */
export const OUTPUT_WINDOW = 128 * 1024;
/** How much recent output of each terminal is kept for browsers that connect later. */
export const KEPT_OUTPUT = 512 * 1024;

/** Why the gateway ended a connection that it had accepted. */
export const CLOSE = {
  /** A message was not valid. */
  invalid: 4400,
  /** Signed out in the meantime. */
  signedOut: 4401,
  /** Deleted in the meantime. */
  notFound: 4404,
  /** The workspace is no longer running. */
  notRunning: 4409,
  /** The agent or the API cannot be reached right now. */
  unavailable: 4503,
} as const;
