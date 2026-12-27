const MASK = "[REDACTED]";
/** Shorter values would hide ordinary words. */
const MIN_SECRET_LENGTH = 8;

// Formats that identify themselves, for secrets we were never told about.
const PATTERNS: [RegExp, string][] = [
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/g, MASK],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, MASK],
  [/\bnpm_[A-Za-z0-9]{36}/g, MASK],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, MASK],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, MASK],
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, MASK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\bAIza[A-Za-z0-9_-]{35}/g, MASK],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, MASK], // JWT
  [/\b(authorization:\s*(?:bearer|basic)\s+)[^\s"']+/gi, `$1${MASK}`],
  [/(\/\/[^\s/:@]{0,100}:)[^\s/@]{1,500}(?=@)/g, `$1${MASK}`], // Password in a URL
];

/** Returns a function that masks the given values, their common encodings and known token formats. */
export function createRedactor(secrets: readonly string[]): (text: string) => string {
  const values = secrets
    // Logs are handled one line at a time, so a multi-line secret has to be matched by line.
    .flatMap((secret) => [secret, ...secret.split(/\r?\n/)])
    .map((secret) => secret.trim())
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .flatMap((secret) => [
      secret,
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1),
      Buffer.from(secret).toString("base64").replace(/=+$/, ""),
    ]);
  // Longest first, so that a secret containing another one is masked as a whole.
  const unique = [...new Set(values)].sort((a, b) => b.length - a.length);

  return (text) => {
    let result = text;
    for (const value of unique) result = result.replaceAll(value, MASK);
    for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
    return result;
  };
}
