// Turns a workload level (workloads.json) and a test type into k6 scenarios and thresholds.
// Every number the test uses is derived here, so a new scale is a data change only.

const WORKLOADS = JSON.parse(open('../workloads.json'));

const num = (name, fallback) => {
  const raw = __ENV[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
};

export const TEST_TYPES = ['smoke', 'load', 'stress', 'spike', 'soak', 'breakpoint'];

/** The workload level, after env overrides and the SCALE multiplier. */
export const loadWorkload = () => {
  const name = __ENV.WORKLOAD || 'rollout';
  const base = WORKLOADS[name];
  if (!base || name.startsWith('$')) {
    const known = Object.keys(WORKLOADS).filter((k) => !k.startsWith('$'));
    throw new Error(`unknown WORKLOAD "${name}"; use one of: ${known.join(', ')}`);
  }
  const scale = num('SCALE', 1);
  const users = base.users;
  return {
    name,
    phase: base.phase,
    scale,
    areas: num('AREAS', base.areas),
    lotsPerDay: num('LOTS_PER_DAY', base.lotsPerDay) * scale,
    activeHours: num('ACTIVE_HOURS', base.activeHours),
    peakFactor: num('PEAK_FACTOR', base.peakFactor),
    peakUsers: Math.ceil(num('PEAK_USERS', base.peakUsers) * scale),
    readsPerSave: num('READS_PER_SAVE', base.readsPerSave),
    exportsPerSave: num('EXPORTS_PER_SAVE', base.exportsPerSave),
    externalViewsPerDay: num('EXTERNAL_VIEWS_PER_DAY', base.externalViewsPerDay) * scale,
    preloadLotsPerArea: num('PRELOAD_LOTS_PER_AREA', base.preloadLotsPerArea),
    users: {
      operators: num('LT_OPERATORS', users.operators),
      supervisors: num('LT_SUPERVISORS', users.supervisors),
      qa: num('LT_QA', users.qa),
    },
  };
};

/**
 * Peak rates in iterations per hour. Saves arrive over the active hours, bunched by the peak
 * factor (end of batch, shift change). Readers and exports follow the saves; external views
 * spread over 12 daytime hours with the same peak factor.
 */
export const peakRates = (w) => {
  const savesPerHour = (w.lotsPerDay / w.activeHours) * w.peakFactor;
  return {
    savesPerHour,
    readsPerHour: savesPerHour * w.readsPerSave + (w.externalViewsPerDay / 12) * w.peakFactor,
    exportsPerHour: savesPerHour * w.exportsPerSave,
  };
};

/**
 * Human think time between steps, scaled (smoke has none). Keep it on for the other tests:
 * real operators pause between photos, and without pauses one VU would pass the API's
 * presign limit of 30 per user per minute, which measures the limit and not capacity.
 */
export const thinkScale = (type) => num('THINK_SCALE', type === 'smoke' ? 0 : 1);

const perHour = (r) => Math.max(1, Math.round(r));

/** VUs an arrival-rate scenario needs: Little's law with room to spare. */
const vusFor = (ratePerHour, journeySeconds) => {
  const busy = (ratePerHour / 3600) * journeySeconds;
  const pre = Math.max(2, Math.ceil(busy * 1.5) + 1);
  return { preAllocatedVUs: pre, maxVUs: Math.max(pre * 4, 10) };
};

/** Seconds one journey takes, so VU pools are sized right (think time dominates). */
const JOURNEY_SECONDS = { save: 45, read: 25, export: 15 };

const arrival = (exec, ratePerHour, stages, journeySeconds, t) => ({
  executor: 'ramping-arrival-rate',
  exec,
  startRate: 0,
  timeUnit: '1h',
  stages: stages.map((s) => ({ duration: s.d, target: perHour(ratePerHour * s.x) })),
  ...vusFor(ratePerHour * Math.max(...stages.map((s) => s.x)), journeySeconds * Math.max(t, 0.1)),
});

const users = (target, stages) => ({
  executor: 'ramping-vus',
  exec: 'activeUser',
  startVUs: 0,
  stages: stages.map((s) => ({ duration: s.d, target: Math.max(1, Math.ceil(target * s.x)) })),
  gracefulRampDown: '30s',
});

/** k6 scenarios for one test type. Stage multipliers (x) scale the peak rates. */
export const buildScenarios = (type, w) => {
  const r = peakRates(w);
  const t = thinkScale(type);
  const dur = __ENV.DURATION;
  const mix = (stages, userStages = stages) => ({
    operator_save: arrival('operatorSave', r.savesPerHour, stages, JOURNEY_SECONDS.save, t),
    report_read: arrival('reportRead', r.readsPerHour, stages, JOURNEY_SECONDS.read, t),
    report_export: arrival('reportExport', r.exportsPerHour, stages, JOURNEY_SECONDS.export, t),
    active_users: users(w.peakUsers, userStages),
  });

  switch (type) {
    case 'smoke':
      // One of each journey, one after the other: a functional check of the whole flow.
      return {
        smoke: { executor: 'shared-iterations', exec: 'smoke', vus: 1, iterations: 1 },
      };
    case 'load':
      return mix([
        { d: '2m', x: 1 },
        { d: dur || '10m', x: 1 },
        { d: '1m', x: 0 },
      ]);
    case 'stress': {
      // Steps of 1x, 2x, 3x and 5x the peak: where does latency bend, what fails first?
      const step = __ENV.STEP_DURATION || '3m';
      const stages = [1, 2, 3, 5].flatMap((x) => [
        { d: '1m', x },
        { d: step, x },
      ]);
      return mix([...stages, { d: '1m', x: 0 }]);
    }
    case 'spike':
      // Shift start: every peak user signs in within a minute (password hashing + DB resume),
      // while saves run at 3x peak for a few minutes.
      return {
        shift_start: {
          executor: 'per-vu-iterations',
          exec: 'shiftStart',
          vus: w.peakUsers,
          iterations: 1,
          maxDuration: '5m',
        },
        operator_save: arrival(
          'operatorSave',
          r.savesPerHour,
          [
            { d: '30s', x: 3 },
            { d: dur || '5m', x: 3 },
            { d: '30s', x: 0 },
          ],
          JOURNEY_SECONDS.save,
          t,
        ),
      };
    case 'soak': {
      // Average (not peak) traffic for hours: leaks, pool exhaustion, token refresh, log volume.
      const avg = 1 / w.peakFactor;
      return mix(
        [
          { d: '5m', x: avg },
          { d: dur || '2h', x: avg },
          { d: '2m', x: 0 },
        ],
        [
          { d: '5m', x: 0.5 },
          { d: dur || '2h', x: 0.5 },
          { d: '2m', x: 0 },
        ],
      );
    }
    case 'breakpoint': {
      // Raise saves (and reads with them) until a threshold fails; the run then stops itself.
      const max = num('MAX_MULTIPLIER', 20);
      const ramp = dur || '20m';
      const stages = [{ d: ramp, x: max }];
      return {
        operator_save: arrival('operatorSave', r.savesPerHour, stages, JOURNEY_SECONDS.save, t),
        report_read: arrival('reportRead', r.readsPerHour, stages, JOURNEY_SECONDS.read, t),
      };
    }
    default:
      throw new Error(`unknown TEST "${type}"; use one of: ${TEST_TYPES.join(', ')}`);
  }
};

/**
 * SPEC section 8 targets (p95). Where SPEC has no target, the value is a working limit,
 * marked "working" in the report. Only breakpoint stops the run when one fails.
 */
export const TARGETS = [
  { endpoint: 'lookup', p95: 300, source: 'SPEC: GET /records/{lotNo} (warm)' },
  { endpoint: 'presign', p95: 200, source: 'SPEC: presign' },
  { endpoint: 'confirm', p95: 500, source: 'working' },
  { endpoint: 'save_version', p95: 500, source: 'SPEC: POST /versions' },
  { endpoint: 'report_record', p95: 500, source: 'SPEC: report search over 1M records' },
  { endpoint: 'report_history', p95: 500, source: 'SPEC: report search over 1M records' },
  { endpoint: 'report_version', p95: 500, source: 'SPEC: report search over 1M records' },
  { endpoint: 'recent', p95: 300, source: 'working' },
  { endpoint: 'export', p95: 10000, source: 'working: synchronous zip, up to 50 photos' },
  { endpoint: 'login', p95: 1500, source: 'working: password hashing' },
];

export const buildThresholds = (type) => {
  const stop = type === 'breakpoint';
  const t = {
    http_req_failed: [{ threshold: 'rate<0.01', abortOnFail: stop, delayAbortEval: '1m' }],
    checks: ['rate>0.99'],
    upload_5_photos: ['p(95)<15000'],
  };
  for (const { endpoint, p95 } of TARGETS) {
    const metric = `http_req_duration{endpoint:${endpoint}}`;
    const watched = stop && (endpoint === 'save_version' || endpoint === 'lookup');
    t[metric] = [{ threshold: `p(95)<${p95}`, abortOnFail: watched, delayAbortEval: '1m' }];
    // Always true: only makes k6 keep a per-endpoint request count for the report.
    t[`http_reqs{endpoint:${endpoint}}`] = ['count>=0'];
  }
  t['http_req_duration{endpoint:s3_put}'] = ['max>=0'];
  return t;
};
