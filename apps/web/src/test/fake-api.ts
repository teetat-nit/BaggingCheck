import type {
  MeResponse,
  RecentSave,
  RecordResponse,
  UsableArea,
  VersionConflictInfo,
} from '@bagcheck/contracts';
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

export const SB_AREA: UsableArea = {
  id: 'a1',
  code: 'SB',
  nameTh: 'ถุงเล็ก',
  nameEn: 'Small bag',
  rules: { minPhotos: 2, maxPhotos: 4, reasonRequiredOnUpdate: true, rulesVersion: 1 },
  myRoles: ['operator'],
};

export const GR_AREA: UsableArea = {
  ...SB_AREA,
  id: 'a2',
  code: 'GR',
  nameTh: 'เม็ด',
  nameEn: 'Granule',
};

/** A saved Lot as GET /records/{lotNo} returns it. */
export const savedRecord = (lotNo: string, area: UsableArea, photoIds: string[], v = 1) =>
  ({
    lotNo,
    area: { id: area.id, code: area.code },
    currentVersion: {
      versionNo: v,
      createdAt: '2026-12-04T01:00:00.000Z',
      createdBy: { id: 'u2', displayName: 'Somchai' },
      reason: null,
      areaRulesVersion: 1,
      photos: photoIds.map((photoId, i) => ({
        photoId,
        position: i + 1,
        contentType: 'image/jpeg' as const,
        width: 1600,
        height: 1200,
        takenAt: null,
        url: `https://s3.test/photos/${photoId}.jpg?sig=x`,
      })),
    },
    urlsExpireAt: '2026-12-04T01:10:00.000Z',
  }) satisfies RecordResponse;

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
  areas: UsableArea[];
  records: Map<string, RecordResponse>;
  recent: RecentSave[];
  /** Answer the next save with 409 as if this user saved first. */
  conflictWith: VersionConflictInfo | null;
  /** Request bodies of POST /versions, with their Idempotency-Key. */
  saves: { body: Record<string, unknown>; key: string | null }[];
  /** Answer the next save with this many 503s first. */
  saveFailures: number;
}

/** Routes fetch() calls to a tiny in-memory BagCheck API. */
export const installFakeApi = (init: Partial<FakeApiState> = {}) => {
  const state: FakeApiState = {
    session: false,
    mustChangePassword: false,
    password: 'correct horse battery',
    me: ME,
    calls: [],
    areas: [SB_AREA],
    records: new Map(),
    recent: [],
    conflictWith: null,
    saves: [],
    saveFailures: 0,
    ...init,
  };
  const fetchMock = vi.fn((input: RequestInfo | URL, reqInit?: RequestInit) => {
    const url = urlOf(input);
    const path = url.replace(/^.*\/api\/v1/, '');
    const method = reqInit?.method ?? 'GET';
    state.calls.push(`${method} ${path}`);
    const body =
      typeof reqInit?.body === 'string' ? (JSON.parse(reqInit.body) as Record<string, string>) : {};
    const headers = new Headers(reqInit?.headers);
    const records = /^\/records\/([^/:]+)(.*)$/.exec(path);
    if (records) {
      const [, lotNo = '', rest] = records;
      return Promise.resolve(recordsRoute(state, method, lotNo, rest ?? '', body, headers));
    }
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
      case 'GET /areas':
        return Promise.resolve(json(200, { areas: state.areas }));
      case 'GET /me/recent':
        return Promise.resolve(json(200, { saves: state.recent }));
      default:
        return Promise.resolve(json(404, { code: 'NOT_FOUND', status: 404 }, true));
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return { state, fetchMock };
};

let photoSeq = 0;

const recordsRoute = (
  state: FakeApiState,
  method: string,
  lotNo: string,
  rest: string,
  body: Record<string, unknown>,
  headers: Headers,
): Response => {
  const rec = state.records.get(lotNo);
  if (rec && !state.areas.some((a) => a.id === rec.area.id)) {
    return json(403, { code: 'AREA_MISMATCH', status: 403 }, true);
  }
  if (method === 'GET' && rest === '') {
    return rec ? json(200, rec) : json(404, { code: 'LOT_NOT_FOUND', status: 404 }, true);
  }
  if (method === 'POST' && rest === '/photos:presign') {
    photoSeq++;
    const photoId = `00000000-0000-7000-8000-${String(photoSeq).padStart(12, '0')}`;
    return json(201, {
      photoId,
      upload: {
        url: `https://s3.test/photos/${photoId}.jpg?sig=put`,
        method: 'PUT',
        headers: { 'content-type': 'image/jpeg', 'x-amz-checksum-sha256': String(body.sha256) },
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
    });
  }
  const confirm = /^\/photos\/([^:]+):confirm$/.exec(rest);
  if (method === 'POST' && confirm) {
    return json(200, { photoId: confirm[1], status: 'confirmed' });
  }
  if (method === 'POST' && rest === '/versions') {
    state.saves.push({ body, key: headers.get('idempotency-key') });
    if (state.saveFailures > 0) {
      state.saveFailures--;
      return json(503, { code: 'INTERNAL', status: 503 }, true);
    }
    if (state.conflictWith) {
      const info = state.conflictWith;
      state.conflictWith = null;
      const area = state.areas.find((a) => a.id === body.areaId) ?? SB_AREA;
      state.records.set(
        lotNo,
        savedRecord(lotNo, area, ['00000000-0000-7000-8000-ffffffffffff'], info.currentVersion),
      );
      return json(409, { code: 'VERSION_CONFLICT', status: 409, extensions: info }, true);
    }
    const current = rec?.currentVersion.versionNo ?? 0;
    if (body.expectedVersion !== current) {
      return json(
        409,
        {
          code: 'VERSION_CONFLICT',
          status: 409,
          extensions: { currentVersion: current, updatedBy: null, updatedAt: null },
        },
        true,
      );
    }
    const ids = body.photoIds as string[];
    const area = state.areas.find((a) => a.id === body.areaId) ?? SB_AREA;
    const saved = savedRecord(lotNo, area, ids, current + 1);
    state.records.set(lotNo, saved);
    state.recent.unshift({
      lotNo,
      versionNo: current + 1,
      areaCode: area.code,
      photoCount: ids.length,
      createdAt: new Date().toISOString(),
    });
    return json(201, {
      lotNo,
      versionNo: current + 1,
      photoCount: ids.length,
      areaRulesVersion: 1,
      createdAt: new Date().toISOString(),
    });
  }
  return json(404, { code: 'NOT_FOUND', status: 404 }, true);
};
