/**
 * Spec test 6 (SEC-03) plus the section 7 threat "IDOR across Areas": with app.user_id set
 * to an SB user, the database itself returns no GR rows, even with no WHERE clause.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../../src/common/ids.js';
import { asRole, createFixture, expectDbError, type Fixture, urls } from './helpers.js';

const RLS_VIOLATION = '42501';

let fx: Fixture;
beforeAll(async () => {
  fx = await createFixture();
});

/** Lot numbers visible to this context, restricted to this file's fixture Areas. */
const visibleLots = (ctx: { userId?: string; allAreas?: boolean }) =>
  asRole(urls().api, ctx, async (c) => {
    const r = await c.query<{ lot_no: string }>(
      'SELECT lot_no FROM evidence_record WHERE lot_no IN ($1, $2) ORDER BY lot_no',
      [fx.sbLot.lotNo, fx.grLot.lotNo],
    );
    return r.rows.map((x) => x.lot_no);
  });

describe('test 6: RLS isolates Areas', () => {
  it('an SB operator sees SB rows only, with no API filter', async () => {
    expect(await visibleLots({ userId: fx.users.sbOperator })).toEqual([fx.sbLot.lotNo]);
  });

  it('hides GR versions, photos and version_photo rows from SB users', async () => {
    const counts = await asRole(urls().api, { userId: fx.users.sbSupervisor }, async (c) => {
      const q = async (sql: string, p: unknown[]) =>
        (await c.query<{ n: number }>(sql, p)).rows[0]!.n;
      return {
        versions: await q('SELECT count(*)::int n FROM version WHERE record_id = $1', [
          fx.grLot.recordId,
        ]),
        photos: await q('SELECT count(*)::int n FROM photo WHERE record_id = $1', [
          fx.grLot.recordId,
        ]),
        links: await q('SELECT count(*)::int n FROM version_photo WHERE version_id = $1', [
          fx.grLot.versionId,
        ]),
        ownVersions: await q('SELECT count(*)::int n FROM version WHERE record_id = $1', [
          fx.sbLot.recordId,
        ]),
      };
    });
    expect(counts).toEqual({ versions: 0, photos: 0, links: 0, ownVersions: 1 });
  });

  it('QA/CS (all_areas) reads every Area', async () => {
    expect(await visibleLots({ userId: fx.users.qa, allAreas: true })).toEqual(
      [fx.sbLot.lotNo, fx.grLot.lotNo].sort(),
    );
  });

  it('fails closed: no session context means no rows', async () => {
    expect(await visibleLots({})).toEqual([]);
  });

  it('a user with no Area assignment sees nothing', async () => {
    expect(await visibleLots({ userId: fx.users.qa })).toEqual([]);
  });
});

describe('RLS write rules (threat: tampering with areaId)', () => {
  it('an SB operator cannot create a Lot in GR', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.sbOperator }, (c) =>
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          `${fx.gr.code}-LOT-7777`,
          fx.gr.id,
          fx.users.sbOperator,
        ]),
      ),
      RLS_VIOLATION,
      /row-level security/,
    );
  });

  it('a supervisor cannot create Lots even in their own Area (operators only)', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.sbSupervisor }, (c) =>
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          `${fx.sb.code}-LOT-7778`,
          fx.sb.id,
          fx.users.sbSupervisor,
        ]),
      ),
      RLS_VIOLATION,
    );
  });

  it('QA/CS all_areas never grants writes', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.qa, allAreas: true }, (c) =>
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          `${fx.sb.code}-LOT-7779`,
          fx.sb.id,
          fx.users.qa,
        ]),
      ),
      RLS_VIOLATION,
    );
  });

  it('cannot attribute a row to someone else (created_by / uploaded_by spoofing)', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.sbOperator }, (c) =>
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          `${fx.sb.code}-LOT-7780`,
          fx.sb.id,
          fx.users.grOperator,
        ]),
      ),
      RLS_VIOLATION,
    );
    const id = uuidv7();
    await expectDbError(
      asRole(urls().api, { userId: fx.users.sbOperator }, (c) =>
        c.query(
          `INSERT INTO photo (id, record_id, s3_key, sha256, bytes, content_type, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'image/jpeg', $5)`,
          [id, fx.sbLot.recordId, `photos/x/${id}.jpg`, 'A'.repeat(43) + '=', fx.users.grOperator],
        ),
      ),
      RLS_VIOLATION,
    );
  });

  it('an SB operator cannot attach a photo to a GR Lot', async () => {
    const id = uuidv7();
    await expectDbError(
      asRole(urls().api, { userId: fx.users.sbOperator }, (c) =>
        c.query(
          `INSERT INTO photo (id, record_id, s3_key, sha256, bytes, content_type, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'image/jpeg', $5)`,
          [id, fx.grLot.recordId, `photos/x/${id}.jpg`, 'A'.repeat(43) + '=', fx.users.sbOperator],
        ),
      ),
      RLS_VIOLATION,
    );
  });

  it('cannot advance another Area’s version counter (update affects 0 rows)', async () => {
    const r = await asRole(urls().api, { userId: fx.users.sbOperator }, (c) =>
      c.query(
        'UPDATE evidence_record SET current_version_no = current_version_no + 1 WHERE id = $1',
        [fx.grLot.recordId],
      ),
    );
    expect(r.rowCount).toBe(0);
  });

  it('reporting role sees everything', async () => {
    const r = await asRole(urls().readonly, {}, (c) =>
      c.query<{ n: number }>(
        'SELECT count(*)::int n FROM evidence_record WHERE lot_no IN ($1, $2)',
        [fx.sbLot.lotNo, fx.grLot.lotNo],
      ),
    );
    expect(r.rows[0]!.n).toBe(2);
  });
});
