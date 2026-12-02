/**
 * Local / Dev seed (spec sections 10 and 13): the 4 initial Areas, one user per role per
 * Area plus a QA/CS user, and 20 Lots (5 per Area) in each state. Idempotent: existing rows
 * are left alone, so it is safe to re-run. Never run against Test or Prod, and never copy
 * production photos into Dev/Test (S3 keys here point at objects that do not exist).
 *
 * Runs as bagcheck_migrator (table owner, not subject to RLS). The DB triggers still apply,
 * so seeded versions follow exactly the same append-only rules as real saves.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { buildPhotoKey, DEFAULT_AREA_RULES } from '@bagcheck/contracts';
import { uuidv7 } from '../src/common/ids.js';
import { type AreaRole, PrismaClient } from '../src/generated/prisma/client.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) throw new Error('MIGRATOR_DATABASE_URL is required');
if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2 }) });

const AREAS = [
  { code: 'SB', nameTh: 'ถุงเล็ก', nameEn: 'Small bag' },
  { code: 'BB', nameTh: 'ถุงใหญ่', nameEn: 'Big bag' },
  { code: 'GR', nameTh: 'บด', nameEn: 'Grinding' },
  { code: 'RP', nameTh: 'รีแพ็ค', nameEn: 'Repack' },
] as const;

const ROLES: AreaRole[] = ['operator', 'supervisor', 'area_admin'];

/** Deterministic fake Entra object ids so the mock issuer (M2) can mint matching tokens. */
const seedOid = (n: number): string => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

const fakeSha256 = (s: string): string => createHash('sha256').update(s).digest('base64');

const ensureUser = async (oid: string, displayName: string, email: string) =>
  (await prisma.appUser.findUnique({ where: { entraOid: oid } })) ??
  prisma.appUser.create({ data: { entraOid: oid, displayName, email } });

const addConfirmedPhoto = async (recordId: string, areaCode: string, lotNo: string, by: string) => {
  const id = uuidv7();
  const s3Key = buildPhotoKey(areaCode, lotNo, id);
  await prisma.photo.create({
    data: {
      id,
      recordId,
      s3Key,
      sha256: fakeSha256(s3Key),
      bytes: 350_000,
      contentType: 'image/jpeg',
      width: 1600,
      height: 1200,
      takenAt: new Date(),
      uploadedBy: by,
    },
  });
  await prisma.photo.update({ where: { id }, data: { status: 'confirmed' } });
  return id;
};

/** Same steps as the API's save-version transaction (section 4), minus the HTTP layer. */
const saveVersion = async (
  recordId: string,
  photoIds: string[],
  by: string,
  reason: string | null,
) => {
  await prisma.$transaction(async (tx) => {
    const rec = await tx.evidenceRecord.findUniqueOrThrow({ where: { id: recordId } });
    const versionNo = rec.currentVersionNo + 1;
    const version = await tx.version.create({
      data: {
        recordId,
        versionNo,
        photoCount: photoIds.length,
        reason,
        areaRulesVersion: 0, // overwritten by the version_before_insert trigger
        createdBy: by,
      },
    });
    await tx.versionPhoto.createMany({
      data: photoIds.map((photoId, position) => ({ versionId: version.id, photoId, position })),
    });
    await tx.evidenceRecord.update({
      where: { id: recordId },
      data: { currentVersionNo: versionNo },
    });
  });
};

const main = async () => {
  let n = 1;
  const qa = await ensureUser(seedOid(n++), 'QA/CS Reviewer', 'qa.cs@bagcheck.local');
  console.log(`QA/CS user ${qa.id}`);

  for (const a of AREAS) {
    const area =
      (await prisma.area.findUnique({ where: { code: a.code } })) ??
      (await prisma.area.create({
        data: {
          ...a,
          minPhotos: DEFAULT_AREA_RULES.minPhotos,
          maxPhotos: DEFAULT_AREA_RULES.maxPhotos,
          reasonRequiredOnUpdate: DEFAULT_AREA_RULES.reasonRequiredOnUpdate,
        },
      }));

    const users: Partial<Record<AreaRole, string>> = {};
    for (const role of ROLES) {
      const u = await ensureUser(
        seedOid(n++),
        `${a.code} ${role.replace('_', ' ')}`,
        `${a.code.toLowerCase()}.${role}@bagcheck.local`,
      );
      users[role] = u.id;
      await prisma.userArea.createMany({
        data: [{ userId: u.id, areaId: area.id, role }],
        skipDuplicates: true,
      });
    }
    const operator = users.operator;
    if (!operator) throw new Error(`no operator seeded for ${a.code}`);

    for (let i = 0; i < 5; i++) {
      const lotNo = `${a.code}-2026-${String(i + 1).padStart(4, '0')}`;
      if (await prisma.evidenceRecord.findUnique({ where: { lotNo } })) continue;

      const rec = await prisma.evidenceRecord.create({
        data: { lotNo, areaId: area.id, createdBy: operator },
      });

      if (i === 0) {
        // Claimed by a first presign, upload not confirmed yet (version 0).
        const id = uuidv7();
        const s3Key = buildPhotoKey(a.code, lotNo, id);
        await prisma.photo.create({
          data: {
            id,
            recordId: rec.id,
            s3Key,
            sha256: fakeSha256(s3Key),
            bytes: 300_000,
            contentType: 'image/jpeg',
            uploadedBy: operator,
          },
        });
        continue;
      }

      const photoCount = i === 3 ? DEFAULT_AREA_RULES.minPhotos : 3;
      const first = [];
      for (let p = 0; p < photoCount; p++)
        first.push(await addConfirmedPhoto(rec.id, a.code, lotNo, operator));
      await saveVersion(rec.id, first, operator, null);

      if (i === 2 || i === 4) {
        // v2: drop the first photo, add a retake.
        const retake = await addConfirmedPhoto(rec.id, a.code, lotNo, operator);
        const v2 = [...first.slice(1), retake];
        await saveVersion(rec.id, v2, operator, 'Retake: first photo was blurred');
        if (i === 4) {
          const extra = await addConfirmedPhoto(rec.id, a.code, lotNo, operator);
          await saveVersion(rec.id, [...v2, extra], operator, 'Added seal close-up');
        }
      }
    }
    console.log(`Area ${a.code}: users and 5 Lots ready`);
  }
};

try {
  await main();
} finally {
  await prisma.$disconnect();
}
