/**
 * Swappable counter store for auth rate limiting.
 *
 * The default implementation keeps counts in process memory (no Redis, pooler-safe).
 * A network-backed store (Redis/Valkey) can implement this same interface later for
 * multi-replica deployments without touching any route — hence the async signatures.
 */
export interface RateLimitHit {
  /** Running attempt count for the key within the current window. */
  count: number;
  /** Epoch milliseconds when the current window resets. */
  resetAt: number;
}

export interface RateLimitStore {
  /** Record one attempt for `key` within a `windowMs` window and return the running total. */
  hit(key: string, windowMs: number): Promise<RateLimitHit>;
  /** Clear a key (e.g. after a successful login) so it starts fresh. */
  reset(key: string): Promise<void>;
}
