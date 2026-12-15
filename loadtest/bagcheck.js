// BagCheck load test (k6). Run it with `pnpm loadtest <test> --workload <level>`; see
// docs/load-testing.md. Journeys follow the real app: an operator scans a Lot, uploads photos
// straight to S3 with presigned URLs and saves a version; supervisors and QA/CS read reports
// and download zips. Synthetic users and data only: never point this at Prod.
import http from 'k6/http';
import exec from 'k6/execution';
import { check, fail, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import * as api from './lib/api.js';
import {
  buildScenarios,
  buildThresholds,
  loadWorkload,
  peakRates,
  thinkScale,
  TEST_TYPES,
} from './lib/config.js';
import { newPhoto } from './lib/photo.js';
import { summarize } from './lib/summary.js';

const TEST = __ENV.TEST || 'smoke';
if (!TEST_TYPES.includes(TEST)) throw new Error(`TEST must be one of ${TEST_TYPES.join(', ')}`);
const W = loadWorkload();
const THINK = thinkScale(TEST);
const PHOTOS_PER_SAVE = Number(__ENV.PHOTOS_PER_SAVE || 5);
/** Share of saves followed by an update (new version with one more photo and a reason). */
const UPDATE_RATIO = Number(__ENV.UPDATE_RATIO ?? 0.05);
/** Share of saves followed by a stale save that must get 409 VERSION_CONFLICT. */
const CONFLICT_RATIO = Number(__ENV.CONFLICT_RATIO ?? 0.02);

export const options = {
  scenarios: buildScenarios(TEST, W),
  thresholds: buildThresholds(TEST),
  // SPEC section 8: the app sends 3 uploads in parallel.
  batchPerHost: 3,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  userAgent: 'bagcheck-loadtest (k6)',
  setupTimeout: '5m',
  noConnectionReuse: false,
};

const upload5 = new Trend('upload_5_photos', true);
const saves = new Counter('saves_ok');
const conflicts = new Counter('conflicts_ok');

/** Random pause of about `seconds`, scaled by THINK_SCALE. */
const think = (seconds) => {
  if (THINK > 0) sleep(seconds * THINK * (0.5 + Math.random()));
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const newLotNo = () =>
  `LT-${api.RUN_ID}-${exec.vu.idInTest.toString(36)}-${exec.vu.iterationInScenario.toString(36)}`
    .toUpperCase()
    .slice(0, 30);

const preloadedLot = (areaCode, count) =>
  `P${areaCode}-${String(1 + Math.floor(Math.random() * count)).padStart(8, '0')}`;

const areaFor = (s, role) => {
  const area = s.areas.find((a) => (a.myRoles ?? []).includes(role));
  if (!area) fail(`${s.user} has no Area as ${role}; re-run pnpm loadtest:seed`);
  return area;
};

/** Presign, PUT to S3 and confirm `n` photos, 3 at a time. Returns the confirmed photo ids. */
const uploadPhotos = (s, lotNo, areaId, n) => {
  const photos = Array.from({ length: n }, newPhoto);
  const started = Date.now();
  const pres = http.batch(photos.map((p) => api.presignRequest(s, lotNo, areaId, p)));
  const slots = pres.map(api.json);
  if (!check(pres, { 'presign 201': (rs) => rs.every((r) => r.status === 201) })) return null;
  const puts = http.batch(slots.map((u, i) => api.putRequest(u.upload, photos[i])));
  if (!check(puts, { 's3 put 200': (rs) => rs.every((r) => r.status === 200) })) return null;
  const conf = http.batch(slots.map((u) => api.confirmRequest(s, lotNo, u.photoId)));
  if (!check(conf, { 'confirm 200': (rs) => rs.every((r) => r.status === 200) })) return null;
  if (n === 5) upload5.add(Date.now() - started);
  return slots.map((u) => u.photoId);
};

/** Creates a Lot with `n` real photos; returns { lotNo, photoIds } or null. */
const createLot = (s, area, n, lotNo = newLotNo()) => {
  const look = api.lookup(s, lotNo);
  check(look, { 'new Lot lookup 404': (r) => r.status === 404 });
  think(20); // scan, then take the photos
  const photoIds = uploadPhotos(s, lotNo, area.id, n);
  if (!photoIds) return null;
  think(5); // review the draft
  const res = api.saveVersion(s, lotNo, { areaId: area.id, expectedVersion: 0, photoIds });
  if (!check(res, { 'save 201': (r) => r.status === 201 })) return null;
  saves.add(1);
  return { lotNo, photoIds };
};

// ---------------------------------------------------------------------------------- setup

/**
 * Checks the target, then creates one fixture Lot per Area with real uploaded photos, so
 * exports have objects to zip and reports work even without the preloaded Lots.
 */
export function setup() {
  const h = api.health();
  if (h.status !== 200) {
    fail(`${api.BASE_URL} is not healthy (HTTP ${h.status}). Is it running (poc: office hours)?`);
  }
  const qa = api.login(api.username('qa', 1));
  const areaCodes = qa.areas.map((a) => a.code);

  let preload = W.preloadLotsPerArea;
  if (preload > 0 && areaCodes.length > 0) {
    const probe = api.reportRecord(qa, `P${areaCodes[0]}-00000001`);
    if (probe.status !== 200) {
      console.warn('No preloaded Lots found: reports use fixture Lots only (pnpm loadtest:seed).');
      preload = 0;
    }
  }

  const fixtures = {};
  const needed = Math.min(W.users.operators, Math.max(W.areas, 1));
  for (let i = 1; i <= needed; i++) {
    const s = api.login(api.username('operator', i));
    const area = areaFor(s, 'operator');
    if (fixtures[area.code]) continue;
    const lotNo = `LT-${api.RUN_ID}-FX-${area.code}`.slice(0, 30);
    const saved = createLot(s, area, PHOTOS_PER_SAVE, lotNo);
    if (saved) fixtures[area.code] = saved.lotNo;
  }
  if (Object.keys(fixtures).length === 0) fail('setup could not save any fixture Lot');

  const r = peakRates(W);
  console.log(
    `workload=${W.name} (${W.phase}) scale=${W.scale} test=${TEST} run=${api.RUN_ID} ` +
      `peak saves/h=${r.savesPerHour.toFixed(0)} reads/h=${r.readsPerHour.toFixed(0)} ` +
      `exports/h=${r.exportsPerHour.toFixed(1)} peak users=${W.peakUsers} preload/Area=${preload}`,
  );
  return { areaCodes, fixtures, preload };
}

// ------------------------------------------------------------------------------- journeys

/** Operator: scan a new Lot, take 5 photos, save; sometimes update it or race a stale save. */
export function operatorSave(_data, force = {}) {
  const s = api.session('operator', W.users.operators);
  const area = areaFor(s, 'operator');
  const n = Math.min(Math.max(PHOTOS_PER_SAVE, area.rules.minPhotos), area.rules.maxPhotos);
  const lot = createLot(s, area, n);
  if (!lot) return;

  if (force.conflict || Math.random() < CONFLICT_RATIO) {
    // Another phone saved first: a save based on version 0 must be refused, not lost.
    const stale = api.saveVersion(
      s,
      lot.lotNo,
      { areaId: area.id, expectedVersion: 0, photoIds: lot.photoIds },
      { expectConflict: true },
    );
    const ok = check(stale, {
      'stale save 409 VERSION_CONFLICT': (r) =>
        r.status === 409 && api.json(r)?.code === 'VERSION_CONFLICT',
    });
    if (ok) conflicts.add(1);
  }

  if (force.update || Math.random() < UPDATE_RATIO) {
    think(10);
    const look = api.lookup(s, lot.lotNo);
    check(look, { 'lookup 200': (r) => r.status === 200 });
    const added = uploadPhotos(s, lot.lotNo, area.id, 1);
    if (!added) return;
    const res = api.saveVersion(s, lot.lotNo, {
      areaId: area.id,
      expectedVersion: 1,
      photoIds: [...lot.photoIds, ...added],
      reason: 'Load test: one photo added',
    });
    if (check(res, { 'update 201': (r) => r.status === 201 })) saves.add(1);
  }
}

/** Supervisor (own Areas) or QA/CS (all Areas): open a Lot, its history and one version. */
export function reportRead(data, role = Math.random() < 0.7 ? 'supervisor' : 'qa') {
  const s = api.session(role, role === 'qa' ? W.users.qa : W.users.supervisors);
  const code = role === 'qa' ? pick(data.areaCodes) : areaFor(s, 'supervisor').code;
  const lotNo =
    data.preload > 0
      ? preloadedLot(code, data.preload)
      : (data.fixtures[code] ?? pick(Object.values(data.fixtures)));
  const rec = api.reportRecord(s, lotNo);
  if (!check(rec, { 'report 200': (r) => r.status === 200 })) return;
  think(8);
  const hist = api.history(s, lotNo);
  check(hist, { 'history 200': (r) => r.status === 200 });
  think(5);
  const v = api.versionDetail(s, lotNo, 1);
  check(v, { 'version 200': (r) => r.status === 200 });
}

/** QA/CS downloads the zip of a Lot that has real photos. */
export function reportExport(data) {
  const s = api.session('qa', W.users.qa);
  const res = api.exportZip(s, pick(Object.values(data.fixtures)));
  check(res, { 'export 200 with url': (r) => r.status === 200 && !!api.json(r)?.url });
  think(5);
}

/** A signed-in operator with the app open: checks recent saves and looks up Lots. */
export function activeUser(data) {
  const s = api.session('operator', W.users.operators);
  const area = areaFor(s, 'operator');
  check(api.recent(s), { 'recent 200': (r) => r.status === 200 });
  think(15);
  const lotNo = data.preload > 0 ? preloadedLot(area.code, data.preload) : newLotNo();
  check(api.lookup(s, lotNo), { 'lookup 200/404': (r) => r.status === 200 || r.status === 404 });
  think(15);
}

/** Shift start: sign in within the first minute and open the home screen. */
export function shiftStart() {
  sleep(Math.random() * 60);
  const i = ((exec.vu.idInTest - 1) % Math.max(1, W.users.operators)) + 1;
  const s = api.login(api.username('operator', i));
  check(api.me(s), { 'me 200': (r) => r.status === 200 });
  check(api.recent(s), { 'recent 200': (r) => r.status === 200 });
}

/** Every journey once, including the update and the 409 race: a functional check. */
export function smoke(data) {
  operatorSave(data, { update: true, conflict: true });
  reportRead(data, 'supervisor');
  reportRead(data, 'qa');
  reportExport(data);
  activeUser(data);
}

export function handleSummary(data) {
  return summarize(data, { test: TEST, workload: W, runId: api.RUN_ID, baseUrl: api.BASE_URL });
}
