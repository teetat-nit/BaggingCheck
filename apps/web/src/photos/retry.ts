/** Spec section 5 step 3: 3 tries with exponential backoff. */
export const MAX_TRIES = 3;
export const BASE_DELAY_MS = 500;

export const isAbort = (err: unknown): boolean =>
  err instanceof DOMException && err.name === 'AbortError';

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export interface RetryOptions {
  shouldRetry: (err: unknown) => boolean;
  signal?: AbortSignal | undefined;
  tries?: number;
  baseDelayMs?: number;
}

/** Runs `fn` until it succeeds, a non-retryable error occurs, or the tries run out. */
export const withRetry = async <T>(
  fn: (attempt: number) => Promise<T>,
  { shouldRetry, signal, tries = MAX_TRIES, baseDelayMs = BASE_DELAY_MS }: RetryOptions,
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (isAbort(err) || attempt >= tries || !shouldRetry(err)) throw err;
      await sleep(baseDelayMs * 2 ** (attempt - 1), signal);
    }
  }
};

/** At most `n` tasks at a time (spec section 6: up to 3 uploads in parallel). */
export const createLimiter = (n: number) => {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (active >= n) return;
    const start = queue.shift();
    if (start) {
      active++;
      start();
    }
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
};
