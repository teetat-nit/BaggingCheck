import { describe, expect, it, vi } from 'vitest';
import { createLimiter, withRetry } from './retry.js';

describe('withRetry (spec section 5: 3 tries, exponential backoff)', () => {
  it('retries retryable errors up to 3 tries, doubling the delay', async () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn().mockRejectedValue(new Error('boom'));
      const p = withRetry(fn, { shouldRetry: () => true, baseDelayMs: 100 });
      const settled = p.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(99);
      expect(fn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fn).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(199);
      expect(fn).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fn).toHaveBeenCalledTimes(3);
      expect(await settled).toEqual(new Error('boom'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops at once on a non-retryable error, and returns the first success', async () => {
    const final = vi.fn().mockRejectedValue(new Error('400'));
    await expect(withRetry(final, { shouldRetry: () => false })).rejects.toThrow('400');
    expect(final).toHaveBeenCalledTimes(1);

    const flaky = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue('ok');
    await expect(withRetry(flaky, { shouldRetry: () => true, baseDelayMs: 1 })).resolves.toBe('ok');
  });

  it('never retries a cancel, and cancelling during the backoff ends it', async () => {
    const aborted = vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    await expect(withRetry(aborted, { shouldRetry: () => true })).rejects.toThrow('Aborted');
    expect(aborted).toHaveBeenCalledTimes(1);

    const ctl = new AbortController();
    const fn = vi.fn().mockRejectedValue(new Error('net'));
    const p = withRetry(fn, { shouldRetry: () => true, signal: ctl.signal, baseDelayMs: 10_000 });
    await Promise.resolve();
    ctl.abort();
    await expect(p).rejects.toThrow('Aborted');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('createLimiter (spec section 6: up to 3 uploads in parallel)', () => {
  it('runs at most n tasks at a time and starts queued ones as others finish', async () => {
    const limit = createLimiter(3);
    let running = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const task = () =>
      new Promise<void>((resolve) => {
        running++;
        peak = Math.max(peak, running);
        releases.push(() => {
          running--;
          resolve();
        });
      });
    const all = Promise.all(Array.from({ length: 5 }, () => limit(task)));
    await Promise.resolve();
    expect(running).toBe(3);
    while (releases.length) {
      releases.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    }
    await all;
    expect(peak).toBe(3);
  });

  it('keeps going after a task fails', async () => {
    const limit = createLimiter(1);
    await expect(limit(() => Promise.reject(new Error('bad')))).rejects.toThrow('bad');
    await expect(limit(() => Promise.resolve(2))).resolves.toBe(2);
  });
});
