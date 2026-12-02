/**
 * Local / Dev seed (spec sections 10 and 13): the 4 initial Areas, one user per role per
 * Area plus a QA/CS user (each with a local login, ADR-009), and 20 Lots (5 per Area). Idempotent: existing rows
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
import { PasswordHasher } from '../src/auth/local/password-hasher.js';
import { uuidv7 } from '../src/common/ids.js';
import { type AppRoleName, type AreaRole, PrismaClient } from '../src/generated/prisma/client.js';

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

/**
 * Shared dev password for every seeded login. Override with SEED_LOCAL_PASSWORD. Seeded users
 * are not forced to change it (convenience in dev); real users are created with
 * must_change_password = true.
 */
const SEED_PASSWORD = process.env.SEED_LOCAL_PASSWORD ?? 'BagCheck-dev-2026';
const hasher = new PasswordHasher();
let seedHash: Promise<string> | undefined;

const APP_ROLE_FOR: Record<AreaRole, AppRoleName> = {
  operator: 'Operator',
  supervisor: 'Supervisor',
  area_admin: 'AreaAdmin',
};

const fakeSha256 = (s: string): string => createHash('sha256').update(s).digest('base64');

/** Creates (once) a user with a local login and one global app role. */
const ensureUser = async (
  username: string,
  displayName: string,
  email: string,
  appRole: AppRoleName,
) => {
  const existing = await prisma.localCredential.findUnique({
    where: { username },
    include: { user: true },
  });
  const user =
    existing?.user ??
    (await prisma.appUser.create({
      data: {
        displayName,
        email,
        localCredential: {
          create: {
            username,
            passwordHash: await (seedHash ??= hasher.hash(SEED_PASSWORD)),
            mustChangePassword: false,
          },
        },
      },
    }));
  await prisma.userAppRole.createMany({
    data: [{ userId: user.id, role: appRole }],
    skipDuplicates: true,
  });
  return user;
};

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
  await ensureUser('qa.cs', 'QA/CS Reviewer', 'qa.cs@bagcheck.local', 'QaCs');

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
      // e.g. sb.operator, sb.supervisor, sb.areaadmin
      const username = `${a.code.toLowerCase()}.${role.replace('_', '')}`;
      const u = await ensureUser(
        username,
        `${a.code} ${role.replace('_', ' ')}`,
        `${username}@bagcheck.local`,
        APP_ROLE_FOR[role],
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
    console.log(
      `Area ${a.code}: users (${a.code.toLowerCase()}.operator / .supervisor / .areaadmin) and 5 Lots ready`,
    );
  }
};

try {
  await main();
  console.log(`Seed logins use password from SEED_LOCAL_PASSWORD (dev default applies if unset).`);
} finally {
  await prisma.$disconnect();
}
