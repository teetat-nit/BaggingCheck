import type { MeResponse } from '@bagcheck/contracts';
import { vi } from 'vitest';

export const ME: MeResponse = {
  id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  displayName: 'SB operator',
  provider: 'local',
  roles: ['Operator'],
  allAreas: false,
  mustChangePassword: false,
  areas: [{ id: 'a1', code: 'SB', nameTh: 'ถุงเล็ก', nameEn: 'Small bag', role: 'operator' }],
};

/** URL of a fetch() input, whichever form it takes. */
export const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const json = (status: number, body: unknown, problem = false) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': problem ? 'application/problem+json' : 'application/json' },
  });

const tokenBody = (mustChangePassword: boolean, token = 'tok-1') => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  mustChangePassword,
});

export interface FakeApiState {
  /** A valid refresh cookie exists (page reload restores the session). */
  session: boolean;
  mustChangePassword: boolean;
  password: string;
  me: MeResponse;
  calls: string[];
}

/** Routes fetch() calls to a tiny in-memory BagCheck API. */
export const installFakeApi = (init: Partial<FakeApiState> = {}) => {
  const state: FakeApiState = {
    session: false,
    mustChangePassword: false,
    password: 'correct horse battery',
    me: ME,
    calls: [],
    ...init,
  };
  const fetchMock = vi.fn((input: RequestInfo | URL, reqInit?: RequestInit) => {
    const url = urlOf(input);
    const path = url.replace(/^.*\/api\/v1/, '');
    const method = reqInit?.method ?? 'GET';
    state.calls.push(`${method} ${path}`);
    const body =
      typeof reqInit?.body === 'string' ? (JSON.parse(reqInit.body) as Record<string, string>) : {};
    const authed = new Headers(reqInit?.headers).get('Authorization')?.startsWith('Bearer ');

    switch (`${method} ${path}`) {
      case 'GET /health':
        return Promise.resolve(json(200, { status: 'ok', db: 'skipped' }));
      case 'GET /auth/providers':
        return Promise.resolve(json(200, { providers: [{ id: 'local', type: 'password' }] }));
      case 'POST /auth/refresh':
        return Promise.resolve(
          state.session
            ? json(200, tokenBody(state.mustChangePassword, 'tok-refreshed'))
            : json(401, { code: 'UNAUTHENTICATED', status: 401 }, true),
        );
      case 'POST /auth/login':
        if (body.username === 'sb.operator' && body.password === state.password) {
          state.session = true;
          return Promise.resolve(json(200, tokenBody(state.mustChangePassword)));
        }
        return Promise.resolve(json(401, { code: 'INVALID_CREDENTIALS', status: 401 }, true));
      case 'POST /auth/logout':
        state.session = false;
        return Promise.resolve(new Response(null, { status: 204 }));
      case 'POST /auth/password':
        if (body.currentPassword !== state.password) {
          return Promise.resolve(json(401, { code: 'INVALID_CREDENTIALS', status: 401 }, true));
        }
        state.password = body.newPassword ?? '';
        state.mustChangePassword = false;
        return Promise.resolve(json(200, tokenBody(false, 'tok-2')));
      case 'GET /me':
        return Promise.resolve(
          authed
            ? json(200, { ...state.me, mustChangePassword: state.mustChangePassword })
            : json(401, { code: 'UNAUTHENTICATED', status: 401 }, true),
        );
      default:
        return Promise.resolve(json(404, { code: 'NOT_FOUND', status: 404 }, true));
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return { state, fetchMock };
};
