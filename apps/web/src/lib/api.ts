import type { ProblemDetails } from '@bagcheck/contracts';

/**
 * Minimal API client for M0. From M3 this is replaced by a client typed from
 * docs/openapi.json (openapi-typescript). Base URL comes from build-time config; locally the
 * Vite dev server proxies /api to the Nest app.
 */
const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDetails | undefined,
  ) {
    super(problem?.title ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

export const apiGet = async <T>(path: string, signal?: AbortSignal): Promise<T> => {
  const res = await fetch(`${BASE}${path}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    // Network-only: never served from or written to any cache (spec section 6).
    cache: 'no-store',
    credentials: 'omit',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const problem = res.headers.get('content-type')?.includes('problem+json')
      ? ((await res.json()) as ProblemDetails)
      : undefined;
    throw new ApiError(res.status, problem);
  }
  return (await res.json()) as T;
};
