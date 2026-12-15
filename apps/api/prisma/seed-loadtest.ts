/**
 * Load-test data (docs/load-testing.md): users for the k6 suite and, optionally, a volume of
 * preloaded Lots so report reads run against a realistic table size (SPEC section 11:
 * "1M seeded records"). Synthetic only. Refuses production, like seed.ts. Idempotent: re-run it
 * with bigger numbers to grow the data; existing rows are kept.
 *
 *   LOADTEST_AREAS=4           Areas: SB, BB, GR, RP, then LT05, LT06, … for larger workloads
 *   LT_OPERATORS=100           lt.op.0001…, spread over the Areas round-robin
 *   LT_SUPERVISORS=20          lt.sv.0001…, spread the same way
 *   LT_QA=10                   lt.qa.0001… (QA/CS, read-only over all Areas)
 *   LOADTEST_LOTS_PER_AREA=0   preloaded Lots per Area: P{AREA}-00000001…, version 1, 5 photos
 *   SEED_LOCAL_PASSWORD        password of every load-test user (dev default as in seed.ts)
 *
 * Preloaded photos point at S3 keys that do not exist: they are for metadata reads only, and
 * the k6 suite exports only Lots it uploaded itself. Runs as bagcheck_migrator (table owner);
 * the DB triggers still check every row, so preloaded data obeys the same invariants.
 */
import { existsSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { DEFAULT_AREA_RULES } from '@bagcheck/contracts';
import { PasswordHasher } from '../src/auth/local/password-hasher.js';
import { type AppRoleName, type AreaRole, PrismaClient } from '../src/generated/prisma/client.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) throw new Error('MIGRATOR_DATABASE_URL is required');
if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');

const count = (name: string, fallback: number, max: number): number => {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${name} must be 0..${max}`);
  return n;
};

const AREAS = count('LOADTEST_AREAS', 4, 99);
const OPERATORS = count('LT_OPERATORS', 100, 9999);
const SUPERVISORS = count('LT_SUPERVISORS', 20, 9999);
const QA = count('LT_QA', 10, 9999);
const LOTS_PER_AREA = count('LOADTEST_LOTS_PER_AREA', 0, 9_999_999);
const BATCH = 2000;
const PHOTOS = 5;

const PASSWORD = process.env.SEED_LOCAL_PASSWORD ?? 'BagCheck-dev-2026';
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2 }) });
const hasher = new PasswordHasher();
let hash: Promise<string> | undefined;

const BASE_AREAS = [
  { code: 'SB', nameTh: 'ถุงเล็ก', nameEn: 'Small bag' },
  { code: 'BB', nameTh: 'ถุงใหญ่', nameEn: 'Big bag' },
  { code: 'GR', nameTh: 'บด', nameEn: 'Grinding' },
  { code: 'RP', nameTh: 'รีแพ็ค', nameEn: 'Repack' },
];

const areaDefs = () =>
  Array.from({ length: AREAS }, (_, i) => {
    const base = BASE_AREAS[i];
    if (base) return base;
    const n = String(i + 1).padStart(2, '0');
    return { code: `LT${n}`, nameTh: `ทดสอบโหลด ${n}`, nameEn: `Load test ${n}` };
  });

const ensureAreas = async () => {
  const out = [];
  for (const a of areaDefs()) {
    out.push(
      (await prisma.area.findUnique({ where: { code: a.code } })) ??
        (await prisma.area.create({
          data: {
            ...a,
            minPhotos: DEFAULT_AREA_RULES.minPhotos,
            maxPhotos: DEFAULT_AREA_RULES.maxPhotos,
            reasonRequiredOnUpdate: DEFAULT_AREA_RULES.reasonRequiredOnUpdate,
          },
        })),
    );
  }
  return out;
};

const ensureUser = async (username: string, displayName: string, role: AppRoleName) => {
  const existing = await prisma.localCredential.findUnique({
    where: { username },
    include: { user: true },
  });
  const user =
    existing?.user ??
    (await prisma.appUser.create({
      data: {
        displayName,
        email: `${username}@loadtest.local`,
        localCredential: {
          create: {
            username,
            passwordHash: await (hash ??= hasher.hash(PASSWORD)),
            mustChangePassword: false,
          },
        },
      },
    }));
  await prisma.userAppRole.createMany({ data: [{ userId: user.id, role }], skipDuplicates: true });
  return user.id;
};

const POOLS: { prefix: string; n: number; role: AppRoleName; areaRole?: AreaRole }[] = [
  { prefix: 'op', n: OPERATORS, role: 'Operator', areaRole: 'operator' },
  { prefix: 'sv', n: SUPERVISORS, role: 'Supervisor', areaRole: 'supervisor' },
  { prefix: 'qa', n: QA, role: 'QaCs' },
];

/** Bulk-inserts preloaded Lots for one Area, in batches, each batch in one transaction. */
const preload = async (area: { id: string; code: string }, operatorId: string) => {
  const prefix = `P${area.code}-`;
  const lot = (n: number) => `${prefix}${String(n).padStart(8, '0')}`;
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM evidence_record WHERE lot_no LIKE ${`${prefix}%`}`;
  const have = rows[0]?.n ?? 0n;
  const started = Date.now();
  for (let from = Number(have) + 1; from <= LOTS_PER_AREA; from += BATCH) {
    const to = Math.min(from + BATCH - 1, LOTS_PER_AREA);
    const lo = lot(from);
    const hi = lot(to);
    await prisma.$transaction(
      async (tx) => {
        // Records over the last 3 years, so date-ordered plans see a realistic spread. Photos
        // take the record's date too: "now" would count against the presign limit per user.
        await tx.$executeRaw`
          INSERT INTO evidence_record (id, lot_no, area_id, created_by, created_at)
          SELECT uuid_generate_v7(), ${prefix}::text || lpad(g::text, 8, '0'), ${area.id}::uuid,
                 ${operatorId}::uuid, now() - random() * interval '1095 days'
          FROM generate_series(${from}::int, ${to}::int) g
          ON CONFLICT (lot_no) DO NOTHING`;
        await tx.$executeRaw`
          INSERT INTO version (id, record_id, version_no, photo_count, area_rules_version, created_by)
          SELECT uuid_generate_v7(), r.id, 1, ${PHOTOS}::int, 0, ${operatorId}::uuid
          FROM evidence_record r
          WHERE r.lot_no BETWEEN ${lo} AND ${hi} AND r.current_version_no = 0`;
        await tx.$executeRaw`
          WITH p AS (
            SELECT r.id AS record_id, r.lot_no, r.created_at, uuid_generate_v7() AS id
            FROM evidence_record r CROSS JOIN generate_series(1, ${PHOTOS}::int) g
            WHERE r.lot_no BETWEEN ${lo} AND ${hi} AND r.current_version_no = 0)
          INSERT INTO photo (id, record_id, s3_key, sha256, bytes, content_type, width, height,
                             uploaded_by, status, created_at, confirmed_at)
          SELECT p.id, p.record_id, 'photos/' || ${area.code}::text || '/' || p.lot_no || '/' || p.id || '.jpg',
                 encode(sha256(convert_to(p.id::text, 'UTF8')), 'base64'), 400000, 'image/jpeg',
                 1600, 1200, ${operatorId}::uuid, 'confirmed', p.created_at, p.created_at
          FROM p`;
        await tx.$executeRaw`
          INSERT INTO version_photo (version_id, photo_id, position)
          SELECT v.id, p.id, row_number() OVER (PARTITION BY p.record_id ORDER BY p.id) - 1
          FROM evidence_record r
          JOIN version v ON v.record_id = r.id AND v.version_no = 1
          JOIN photo p ON p.record_id = r.id
          WHERE r.lot_no BETWEEN ${lo} AND ${hi} AND r.current_version_no = 0`;
        await tx.$executeRaw`
          UPDATE evidence_record SET current_version_no = 1
          WHERE lot_no BETWEEN ${lo} AND ${hi} AND current_version_no = 0`;
      },
      { timeout: 120_000 },
    );
    if (to % 50_000 === 0) {
      const rate = Math.round(((to - Number(have)) / (Date.now() - started)) * 1000);
      console.log(
        `  ${area.code}: ${to.toLocaleString()} / ${LOTS_PER_AREA.toLocaleString()} (${rate}/s)`,
      );
    }
  }
  console.log(`  ${area.code}: ${LOTS_PER_AREA.toLocaleString()} preloaded Lots`);
};

const main = async () => {
  const areas = await ensureAreas();
  console.log(`Areas: ${areas.map((a) => a.code).join(', ')}`);

  const firstOperator: Record<string, string> = {};
  for (const pool of POOLS) {
    for (let i = 1; i <= pool.n; i++) {
      const username = `lt.${pool.prefix}.${String(i).padStart(4, '0')}`;
      const userId = await ensureUser(username, `Load test ${pool.prefix} ${i}`, pool.role);
      if (pool.areaRole) {
        const area = areas[(i - 1) % areas.length];
        if (!area) throw new Error('LOADTEST_AREAS must be at least 1');
        await prisma.userArea.createMany({
          data: [{ userId, areaId: area.id, role: pool.areaRole }],
          skipDuplicates: true,
        });
        if (pool.areaRole === 'operator') firstOperator[area.id] ??= userId;
      }
    }
    console.log(`Users: ${pool.n} × lt.${pool.prefix}.NNNN (${pool.role})`);
  }

  if (LOTS_PER_AREA > 0) {
    console.log(`Preloading ${LOTS_PER_AREA.toLocaleString()} Lots per Area…`);
    for (const area of areas) {
      const op = firstOperator[area.id];
      if (!op) throw new Error(`no load-test operator in ${area.code}: raise LT_OPERATORS`);
      await preload(area, op);
    }
    await prisma.$executeRawUnsafe('ANALYZE evidence_record, version, photo, version_photo');
  }
  console.log('Load-test seed done.');
};

try {
  await main();
} finally {
  await prisma.$disconnect();
}
