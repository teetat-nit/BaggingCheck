/**
 * Spec test 5 (SEC-03): the bagcheck_api role cannot rewrite history, and nothing can.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../../src/common/ids.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  asRole,
  connect,
  createFixture,
  expectDbError,
  type Fixture,
  insertPhoto,
  urls,
} from './helpers.js';

const PERMISSION_DENIED = '42501';
const APPEND_ONLY = '23000';

let fx: Fixture;
beforeAll(async () => {
  fx = await createFixture();
});

describe('test 5: bagcheck_api cannot modify append-only data', () => {
  const asSbOperator = <T>(fn: Parameters<typeof asRole<T>>[2]) =>
    asRole(urls().api, { userId: fx.users.sbOperator }, fn);

  it('refuses UPDATE version', async () => {
    await expectDbError(
      asSbOperator((c) =>
        c.query("UPDATE version SET reason = 'x' WHERE id = $1", [fx.sbLot.versionId]),
      ),
      PERMISSION_DENIED,
    );
  });

  it('refuses DELETE photo', async () => {
    await expectDbError(
      asSbOperator((c) => c.query('DELETE FROM photo WHERE id = $1', [fx.sbLot.photoIds[0]])),
      PERMISSION_DENIED,
    );
  });

  it.each([
    ['DELETE FROM version WHERE id = $1', 'versionId'],
    ['UPDATE version_photo SET position = 9 WHERE version_id = $1', 'versionId'],
    ['DELETE FROM version_photo WHERE version_id = $1', 'versionId'],
    ['DELETE FROM evidence_record WHERE id = $1', 'recordId'],
    ["UPDATE evidence_record SET lot_no = 'HACKED-0001' WHERE id = $1", 'recordId'],
  ] as const)('refuses %s', async (sql, key) => {
    await expectDbError(
      asSbOperator((c) => c.query(sql, [fx.sbLot[key]])),
      PERMISSION_DENIED,
    );
  });

  it('refuses any write to audit_log (trail is written by triggers only)', async () => {
    await expectDbError(
      asSbOperator((c) =>
        c.query("INSERT INTO audit_log (entity, entity_id, action) VALUES ('area', $1, 'update')", [
          fx.sb.id,
        ]),
      ),
      PERMISSION_DENIED,
    );
    await expectDbError(
      asSbOperator((c) => c.query('DELETE FROM audit_log')),
      PERMISSION_DENIED,
    );
  });

  it('refuses DDL', async () => {
    await expectDbError(
      asSbOperator((c) => c.query('CREATE TABLE evil (id int)')),
      PERMISSION_DENIED,
    );
    await expectDbError(
      asSbOperator((c) => c.query('DROP TABLE version')),
      PERMISSION_DENIED,
    );
  });

  it('refuses inserting a photo directly as confirmed (must go through S3 checksum confirm)', async () => {
    const id = uuidv7();
    await expectDbError(
      asSbOperator((c) =>
        c.query(
          `INSERT INTO photo (id, record_id, s3_key, sha256, bytes, content_type, uploaded_by, status)
           VALUES ($1, $2, $3, $4, 1, 'image/jpeg', $5, 'confirmed')`,
          [id, fx.sbLot.recordId, `photos/x/${id}.jpg`, 'A'.repeat(43) + '=', fx.users.sbOperator],
        ),
      ),
      PERMISSION_DENIED,
    );
  });

  it('refuses backdating a version', async () => {
    await expectDbError(
      asSbOperator((c) =>
        c.query(
          `INSERT INTO version (record_id, version_no, photo_count, area_rules_version, created_by, created_at)
           VALUES ($1, 2, 1, 1, $2, '2020-01-01')`,
          [fx.sbLot.recordId, fx.users.sbOperator],
        ),
      ),
      PERMISSION_DENIED,
    );
  });

  it('bagcheck_readonly can read but not write', async () => {
    const n = await asRole(urls().readonly, {}, (c) =>
      c.query<{ n: number }>('SELECT count(*)::int AS n FROM version'),
    );
    expect(n.rows[0]!.n).toBeGreaterThanOrEqual(2);
    await expectDbError(
      asRole(urls().readonly, {}, (c) => c.query("UPDATE area SET name_en = 'x'")),
      PERMISSION_DENIED,
    );
    await expectDbError(
      asRole(urls().readonly, {}, (c) => c.query('SELECT * FROM idempotency_key')),
      PERMISSION_DENIED,
    );
  });
});

describe('append-only triggers also bind the schema owner', () => {
  it('refuses UPDATE/DELETE/TRUNCATE on version even as bagcheck_migrator', async () => {
    const c = await connect(urls().migrator);
    try {
      await expectDbError(
        c.query("UPDATE version SET reason = 'x' WHERE id = $1", [fx.sbLot.versionId]),
        APPEND_ONLY,
        /append-only/,
      );
      await expectDbError(c.query('DELETE FROM version_photo'), APPEND_ONLY, /append-only/);
      await expectDbError(c.query('TRUNCATE version CASCADE'), APPEND_ONLY, /append-only/);
      await expectDbError(
        c.query('DELETE FROM photo WHERE id = $1', [fx.sbLot.photoIds[0]]),
        APPEND_ONLY,
        /confirmed photos/,
      );
      await expectDbError(
        c.query("UPDATE photo SET status = 'pending' WHERE id = $1", [fx.sbLot.photoIds[0]]),
        APPEND_ONLY,
        /pending -> confirmed/,
      );
    } finally {
      await c.end();
    }
  });
});

describe('positive control: the API role can do a real save through Prisma', () => {
  it('claims a Lot, uploads + confirms a photo, saves v1 and advances the record', async () => {
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: urls().api, max: 1 }),
    });
    try {
      const lotNo = `${fx.sb.code}-LOT-0099`;
      const result = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.user_id', ${fx.users.sbOperator}, true),
                                  set_config('app.all_areas', 'false', true)`;
        const rec = await tx.evidenceRecord.create({
          data: { lotNo, areaId: fx.sb.id, createdBy: fx.users.sbOperator },
        });
        const photoId = uuidv7();
        await tx.photo.create({
          data: {
            id: photoId,
            recordId: rec.id,
            s3Key: `photos/${fx.sb.code}/${lotNo}/${photoId}.jpg`,
            sha256: 'A'.repeat(43) + '=',
            bytes: 1000,
            contentType: 'image/jpeg',
            uploadedBy: fx.users.sbOperator,
          },
        });
        const confirmed = await tx.photo.update({
          where: { id: photoId },
          data: { status: 'confirmed' },
        });
        const v = await tx.version.create({
          data: {
            recordId: rec.id,
            versionNo: 1,
            photoCount: 1,
            areaRulesVersion: 999, // ignored: the trigger records the Area's real rules_version
            createdBy: fx.users.sbOperator,
          },
        });
        await tx.versionPhoto.create({ data: { versionId: v.id, photoId, position: 0 } });
        const updated = await tx.evidenceRecord.update({
          where: { id: rec.id },
          data: { currentVersionNo: 1 },
        });
        return { confirmed, v, updated };
      });

      expect(result.confirmed.confirmedAt).toBeInstanceOf(Date);
      expect(result.v.areaRulesVersion).toBe(1);
      expect(result.updated.currentVersionNo).toBe(1);
    } finally {
      await prisma.$disconnect();
    }
  });

  it('can still confirm a pending photo it uploaded, once', async () => {
    const owner = await connect(urls().migrator);
    let pid: string;
    try {
      pid = await insertPhoto(
        owner,
        fx.sbLot.recordId,
        fx.sb.code,
        fx.sbLot.lotNo,
        fx.users.sbOperator,
        {
          confirm: false,
        },
      );
    } finally {
      await owner.end();
    }
    const n = await asRole(urls().api, { userId: fx.users.sbOperator }, (c) =>
      c.query("UPDATE photo SET status = 'confirmed' WHERE id = $1", [pid]),
    );
    expect(n.rowCount).toBe(1);
  });
});
