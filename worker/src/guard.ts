/**
 * Light abuse protection for the free signaling Worker.
 */

/**
 * Only our own site may open rooms. Without this, any web page could use our
 * Worker (and our TURN quota). ALLOWED_ORIGINS is a comma-separated list,
 * e.g. "https://together.pages.dev"; unset means allow all (local dev).
 */
export function isAllowedOrigin(origin: string | null, allowed: string | undefined): boolean {
  if (!allowed?.trim()) return true;
  if (!origin) return false;
  return allowed
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .includes(origin.replace(/\/$/, ""));
}

/**
 * Fixed-window counter: at most `limit` hits per key per `windowMs`.
 *
 * It lives in the Worker's memory, so each Cloudflare location (and each
 * instance) counts separately. That's deliberately simple, free and
 * "best effort": enough to make guessing room codes slow, not a precise quota.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || now >= entry.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      this.sweep(now);
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  /** Forget expired keys so memory doesn't grow without bound. */
  private sweep(now: number): void {
    if (this.hits.size < 1000) return;
    for (const [k, v] of this.hits) if (now >= v.resetAt) this.hits.delete(k);
  }
}
