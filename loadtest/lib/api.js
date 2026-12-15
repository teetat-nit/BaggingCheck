// BagCheck API client for k6: sign-in, per-VU sessions and one function per endpoint.
// Every request carries an `endpoint` tag (thresholds and the report group by it) and a
// fixed `name`, so Lot numbers never become metric labels (SPEC section 12: no per-Lot
// cardinality).
import http from 'k6/http';
import crypto from 'k6/crypto';
import exec from 'k6/execution';
import { check, fail } from 'k6';

export const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const API = `${BASE_URL}/api/v1`;
/** Seeded load-test users share one password (SEED_LOCAL_PASSWORD of the target). */
const PASSWORD = __ENV.LOADTEST_PASSWORD || 'BagCheck-dev-2026';
/** Marks this run in API logs: filter on it to see only load-test traffic. */
export const RUN_ID = (__ENV.RUN_ID || Date.now().toString(36).slice(-6)).toUpperCase();

const OK_404 = http.expectedStatuses({ min: 200, max: 299 }, 404);
const OK_409 = http.expectedStatuses(409);

export const uuid = () => {
  const b = new Uint8Array(crypto.randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** Load-test usernames from apps/api/prisma/seed-loadtest.ts: lt.op.0001, lt.sv.0001, lt.qa.0001. */
export const POOLS = { operator: 'op', supervisor: 'sv', qa: 'qa' };
export const username = (role, i) => `lt.${POOLS[role]}.${String(i).padStart(4, '0')}`;

const json = (res) => {
  try {
    return res.json();
  } catch {
    return null;
  }
};

/** Iteration id for logs; setup() has no scenario, so k6 throws there. */
const iteration = () => {
  try {
    return `${exec.vu.idInTest}-${exec.vu.iterationInScenario}`;
  } catch {
    return 'setup';
  }
};

const params = (s, endpoint, name, extra = {}) => ({
  headers: {
    'content-type': 'application/json',
    'x-correlation-id': `lt-${RUN_ID}-${iteration()}`,
    ...(s ? { authorization: `Bearer ${s.token}` } : {}),
    ...(extra.headers ?? {}),
  },
  tags: { endpoint, name },
  ...(extra.responseCallback ? { responseCallback: extra.responseCallback } : {}),
});

export const health = () =>
  http.get(`${API}/health`, { tags: { endpoint: 'health', name: 'GET /health' } });

/** Signs in and loads the caller's Areas. */
export const login = (user) => {
  const res = http.post(
    `${API}/auth/login`,
    JSON.stringify({ username: user, password: PASSWORD }),
    params(null, 'login', 'POST /auth/login', { headers: { 'x-bagcheck-csrf': '1' } }),
  );
  const ok = check(res, { 'login 200': (r) => r.status === 200 });
  const body = ok ? json(res) : null;
  if (!body?.accessToken) {
    fail(`login failed for ${user}: HTTP ${res.status}. Seed users first (pnpm loadtest:seed).`);
  }
  const s = {
    user,
    token: body.accessToken,
    // Sign in again a minute before the access token ends (long soak runs).
    renewAt: Date.now() + Math.max(60, body.expiresIn - 60) * 1000,
  };
  const areas = http.get(`${API}/areas`, params(s, 'areas', 'GET /areas'));
  check(areas, { 'areas 200': (r) => r.status === 200 });
  s.areas = json(areas)?.areas ?? [];
  return s;
};

// One session per VU and role, reused across iterations (like a phone that stays signed in).
const sessions = {};

/** The VU's own user in a role pool; VUs share users only when the pool is smaller. */
export const session = (role, poolSize) => {
  const cached = sessions[role];
  if (cached && Date.now() < cached.renewAt) return cached;
  const i = ((exec.vu.idInTest - 1) % Math.max(1, poolSize)) + 1;
  sessions[role] = login(username(role, i));
  return sessions[role];
};

export const me = (s) => http.get(`${API}/me`, params(s, 'me', 'GET /me'));

export const recent = (s) => http.get(`${API}/me/recent`, params(s, 'recent', 'GET /me/recent'));

/** Operator Lot lookup after a scan: 404 means a new Lot and is a normal answer. */
export const lookup = (s, lotNo) =>
  http.get(
    `${API}/records/${lotNo}`,
    params(s, 'lookup', 'GET /records/{lotNo}', { responseCallback: OK_404 }),
  );

export const presignRequest = (s, lotNo, areaId, photo) => ({
  method: 'POST',
  url: `${API}/records/${lotNo}/photos:presign`,
  body: JSON.stringify({
    areaId,
    contentType: photo.contentType,
    bytes: photo.bytes,
    sha256: photo.sha256,
    width: 1600,
    height: 1200,
    takenAt: new Date().toISOString(),
  }),
  params: params(s, 'presign', 'POST /records/{lotNo}/photos:presign'),
});

/** The PUT goes straight to S3 with exactly the signed headers (photo bytes skip the API). */
export const putRequest = (upload, photo) => ({
  method: 'PUT',
  url: upload.url,
  body: photo.body,
  params: { headers: upload.headers, tags: { endpoint: 's3_put', name: 'PUT s3 photo' } },
});

export const confirmRequest = (s, lotNo, photoId) => ({
  method: 'POST',
  url: `${API}/records/${lotNo}/photos/${photoId}:confirm`,
  body: '{}',
  params: params(s, 'confirm', 'POST /records/{lotNo}/photos/{photoId}:confirm'),
});

export const saveVersion = (s, lotNo, body, { expectConflict = false } = {}) =>
  http.post(
    `${API}/records/${lotNo}/versions`,
    JSON.stringify(body),
    params(s, 'save_version', 'POST /records/{lotNo}/versions', {
      headers: { 'idempotency-key': uuid() },
      ...(expectConflict ? { responseCallback: OK_409 } : {}),
    }),
  );

export const reportRecord = (s, lotNo) =>
  http.get(`${API}/records/${lotNo}`, params(s, 'report_record', 'GET /records/{lotNo} (report)'));

export const history = (s, lotNo) =>
  http.get(
    `${API}/records/${lotNo}/versions`,
    params(s, 'report_history', 'GET /records/{lotNo}/versions'),
  );

export const versionDetail = (s, lotNo, n) =>
  http.get(
    `${API}/records/${lotNo}/versions/${n}`,
    params(s, 'report_version', 'GET /records/{lotNo}/versions/{n}'),
  );

export const exportZip = (s, lotNo) =>
  http.post(
    `${API}/records/${lotNo}/export`,
    '{}',
    params(s, 'export', 'POST /records/{lotNo}/export'),
  );

export { json };
