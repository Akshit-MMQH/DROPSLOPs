import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface Vault {
  encrypt(value: string, context: string): string;
  /** Throws if the key or the context is not the one used to encrypt, or if the text was changed. */
  decrypt(encrypted: string, context: string): string;
}

/**
 * Encrypts values with AES-256-GCM. The context says what a value belongs to. It is not secret, but
 * it is authenticated, so an encrypted value cannot be moved to another project or name.
 */
export function createVault(base64Key: string): Vault {
  const key = Buffer.from(base64Key, "base64");
  return {
    encrypt(value, context) {
      const iv = randomBytes(IV_BYTES); // Must never repeat with the same key
      const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return [VERSION, ...[iv, cipher.getAuthTag(), data].map((part) => part.toString("base64"))].join(".");
    },
    decrypt(encrypted, context) {
      const [version, iv, tag, data] = encrypted.split(".");
      if (version !== VERSION || !iv || !tag || data === undefined) throw new Error("Unknown encryption format");
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "base64"), { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
    },
  };
}

export const variableContext = (projectId: string, name: string) => `variable:${projectId}:${name}`;
