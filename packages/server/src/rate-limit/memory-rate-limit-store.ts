import type { RateLimitHit, RateLimitStore } from './rate-limit-store.js';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface MemoryRateLimitStoreOptions {
  /** Hard cap on tracked keys so a flood of unique keys can't exhaust memory. */
  maxKeys?: number;
  /** How often expired keys are swept out. Set to 0 to disable the sweeper. */
  sweepIntervalMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

/**
 * In-memory fixed-window counter. Insertion order in the Map doubles as an LRU:
 * touched keys move to the back, and eviction drops from the front (oldest).
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxKeys: number;
  private readonly now: () => number;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: MemoryRateLimitStoreOptions = {}) {
    this.maxKeys = options.maxKeys ?? 100_000;
    this.now = options.now ?? ((): number => Date.now());

    const interval = options.sweepIntervalMs ?? 60_000;
    if (interval > 0) {
      this.sweepTimer = setInterval(() => {
        this.sweep();
      }, interval);
      // Never keep the process alive just for the sweeper.
      this.sweepTimer.unref();
    }
  }

  hit(key: string, windowMs: number): Promise<RateLimitHit> {
    const now = this.now();
    let bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
    } else {
      // Refresh LRU position by re-inserting at the back.
      this.buckets.delete(key);
    }

    bucket.count += 1;
    this.buckets.set(key, bucket);
    this.evictIfNeeded();

    return Promise.resolve({ count: bucket.count, resetAt: bucket.resetAt });
  }

  reset(key: string): Promise<void> {
    this.buckets.delete(key);
    return Promise.resolve();
  }

  /** Stop the background sweeper (call on server shutdown). */
  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }

  private evictIfNeeded(): void {
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.buckets.delete(oldest);
    }
  }
}
