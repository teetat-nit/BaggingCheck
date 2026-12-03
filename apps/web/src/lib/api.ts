import type { ProblemDetails } from '@bagcheck/contracts';

/**
 * Minimal API client. Request/response types come from @bagcheck/contracts, which the API's
 * DTOs implement, so a contract change breaks both sides at compile time. Base URL comes from
 * build-time config; locally the Vite dev server proxies /api to the Nest app (same origin).
 */
export const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDetails | undefined,
  ) {
    super(problem?.title ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }

  get code(): string | undefined {
    return this.problem?.code;
  }

  /** Server errors, throttling and gateway hiccups are worth retrying; 4xx answers are not. */
  get retryable(): boolean {
    return this.status >= 500 || this.status === 429 || this.status === 408;
  }
}

export const toApiError = async (res: Response): Promise<ApiError> => {
  const problem = res.headers.get('content-type')?.includes('problem+json')
    ? ((await res.json()) as ProblemDetails)
    : undefined;
  return new ApiError(res.status, problem);
};

/**
 * Where bearer tokens come from. Set by the AuthProvider, so this module does not care which
 * sign-in method (local password today, Microsoft 365 later) produced the token.
 */
export interface TokenSource {
  getAccessToken(): Promise<string | null>;
  /** Called once on a 401: try a silent refresh. True = retry the request. */
  onUnauthorized(): Promise<boolean>;
}

let tokenSource: TokenSource | undefined;
export const setTokenSource = (source: TokenSource | undefined): void => {
  tokenSource = source;
};

interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal | undefined;
  /** false for public endpoints (health, provider list). */
  auth?: boolean;
  headers?: Record<string, string>;
}

export const apiRequest = async <T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  { body, signal, auth = true, headers = {} }: RequestOptions = {},
): Promise<T> => {
  const send = async () => {
    const token = auth ? await tokenSource?.getAccessToken() : null;
    return fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      // Network-only: never served from or written to any cache (spec section 6).
      cache: 'no-store',
      // Bearer token only; the refresh cookie is sent solely to /auth/* by the auth client.
      credentials: 'omit',
      ...(signal ? { signal } : {}),
    });
  };

  let res = await send();
  if (res.status === 401 && auth && tokenSource && (await tokenSource.onUnauthorized())) {
    res = await send();
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
};

export const apiGet = <T>(path: string, signal?: AbortSignal, auth = true): Promise<T> =>
  apiRequest<T>('GET', path, { signal, auth });
