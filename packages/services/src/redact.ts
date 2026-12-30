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

/**
 * Returns a function that masks the given values, their common encodings and known token formats.
 * Pass `cut` for text whose end is missing: a secret that starts before the cut is then masked too.
 */
export function createRedactor(secrets: readonly string[]): (text: string, cut?: boolean) => string {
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
  // Found by their first characters. Searching for each of them in every line would let one project
  // with many variables keep the worker busy for half an hour.
  const byStart = new Map<string, string[]>();
  for (const value of new Set(values)) {
    const start = value.slice(0, MIN_SECRET_LENGTH);
    const others = byStart.get(start);
    if (others) others.push(value);
    else byStart.set(start, [value]);
  }

  function maskValues(text: string, cut: boolean): string {
    let result = "";
    let copied = 0;
    for (let i = 0; i <= text.length - MIN_SECRET_LENGTH; i++) {
      let end = 0;
      for (const value of byStart.get(text.slice(i, i + MIN_SECRET_LENGTH)) ?? []) {
        if (text.startsWith(value, i)) end = Math.max(end, i + value.length);
        else if (cut && i + value.length > text.length && value.startsWith(text.slice(i))) end = text.length;
      }
      if (end <= copied) continue;
      // Secrets that overlap are masked as one.
      if (i >= copied) result += text.slice(copied, i) + MASK;
      copied = end;
    }
    return result + text.slice(copied);
  }

  return (text, cut = false) => {
    let result = byStart.size > 0 ? maskValues(text, cut) : text;
    for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
    return result;
  };
}
