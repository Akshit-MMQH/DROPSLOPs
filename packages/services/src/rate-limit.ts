import { isIPv6 } from "node:net";

const MAX_KEYS = 20_000;

/** Allows `limit` requests at once for each key. They come back evenly over the given seconds. */
export class RateLimiter {
  private readonly buckets = new Map<string, { left: number; at: number }>();
  private readonly limit: number;
  private readonly seconds: number;

  constructor(limit: number, seconds: number) {
    this.limit = limit;
    this.seconds = seconds;
  }

  /** Returns 0 if the request may go ahead, or how many seconds to wait. */
  take(key: string, now = Date.now()): number {
    const perSecond = this.limit / this.seconds;
    const bucket = this.buckets.get(key);
    const refilled = bucket ? bucket.left + (Math.max(0, now - bucket.at) / 1000) * perSecond : this.limit;
    const available = Math.min(this.limit, refilled);
    const allowed = available >= 1;
    // Deleted first, so that the map stays sorted by last use.
    this.buckets.delete(key);
    this.buckets.set(key, { left: allowed ? available - 1 : available, at: now });
    if (this.buckets.size > MAX_KEYS) {
      const [oldest] = this.buckets.keys();
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
    return allowed ? 0 : Math.ceil((1 - available) / perSecond);
  }
}

/** Limits how many things are going on at the same time, for each key and in total. */
export class Slots {
  private readonly used = new Map<string, number>();
  private total = 0;
  private readonly perKey: number;
  private readonly max: number;

  constructor(perKey: number, max: number) {
    this.perKey = perKey;
    this.max = max;
  }

  /** Returns a function that gives the slot back, or null if there is none left. */
  take(key: string): (() => void) | null {
    const used = this.used.get(key) ?? 0;
    if (used >= this.perKey || this.total >= this.max) return null;
    this.used.set(key, used + 1);
    this.total += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total -= 1;
      const left = (this.used.get(key) ?? 1) - 1;
      if (left > 0) this.used.set(key, left);
      else this.used.delete(key);
    };
  }
}

/**
 * Who a request comes from, as a key for the limits above. Behind the tunnel, every connection comes
 * from this machine, and Cloudflare adds the visitor's address and overwrites any that was sent.
 */
export function clientKey(remoteAddress: string | undefined, connectingIp: string | null | undefined, isPublic: boolean) {
  const address = (isPublic && connectingIp?.trim()) || remoteAddress || "unknown";
  if (!isIPv6(address) || address.startsWith("::ffff:")) return address;
  // One connection usually gets a whole /64, so the last half says nothing about who it is.
  const [start = "", end] = address.toLowerCase().split("::");
  const groups = start.split(":").filter(Boolean);
  if (end !== undefined) {
    const last = end.split(":").filter(Boolean);
    while (groups.length + last.length < 8) groups.push("0");
    groups.push(...last);
  }
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
