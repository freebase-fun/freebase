import { describe, expect, it } from 'vitest';
import { MemoryRateLimitStore } from './memory-rate-limit-store.js';

describe('MemoryRateLimitStore', () => {
  it('counts repeated attempts within a window', async () => {
    const now = 1_000;
    const store = new MemoryRateLimitStore({ sweepIntervalMs: 0, now: () => now });

    const first = await store.hit('k', 1_000);
    const second = await store.hit('k', 1_000);

    expect(first.count).toBe(1);
    expect(second.count).toBe(2);
    // The window anchors to the first hit.
    expect(second.resetAt).toBe(2_000);
  });

  it('starts a fresh window once the previous one elapses', async () => {
    let now = 0;
    const store = new MemoryRateLimitStore({ sweepIntervalMs: 0, now: () => now });

    await store.hit('k', 1_000); // count 1, resetAt 1000
    now = 1_000; // window boundary reached
    const next = await store.hit('k', 1_000);

    expect(next.count).toBe(1);
    expect(next.resetAt).toBe(2_000);
  });

  it('reset() clears a key so it starts over', async () => {
    const store = new MemoryRateLimitStore({ sweepIntervalMs: 0 });

    await store.hit('k', 1_000);
    await store.hit('k', 1_000);
    await store.reset('k');
    const after = await store.hit('k', 1_000);

    expect(after.count).toBe(1);
  });

  it('evicts the oldest key once the cap is exceeded', async () => {
    const store = new MemoryRateLimitStore({ sweepIntervalMs: 0, maxKeys: 2 });

    await store.hit('a', 10_000);
    await store.hit('b', 10_000);
    await store.hit('c', 10_000); // size would be 3 -> evicts 'a'

    const reAdded = await store.hit('a', 10_000);
    expect(reAdded.count).toBe(1); // 'a' had been evicted
  });
});
