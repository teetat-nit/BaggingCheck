/**
 * Spec test 9 (Area code lock / delete / retire) and the other section 1 invariants that the
 * database enforces on its own: Lot normalisation, fixed Area, version counter, rule versions,
 * concurrent saves, audit trail and pending-photo cleanup.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  connect,
  createFixture,
  expectDbError,
  type Fixture,
  insertPhoto,
  insertVersion,
  urls,
} from './helpers.js';

let fx: Fixture;
beforeAll(async () => {
  fx = await createFixture();
});

const asAdmin = <T>(fn: Parameters<typeof asRole<T>>[2], commit = false) =>
  asRole(urls().api, { userId: fx.users.sbAdmin }, fn, { commit });

describe('test 9: Area master rules', () => {
  it('allows changing the code of an Area that was never used', async () => {
    const r = await asAdmin(async (c) => {
      const a = await c.query<{ id: string }>(
        "INSERT INTO area (code, name_th, name_en) VALUES ('ZZTEMP1', 'x', 'x') RETURNING id",
      );
      return c.query("UPDATE area SET code = 'ZZTEMP2' WHERE id = $1", [a.rows[0]!.id]);
    });
    expect(r.rowCount).toBe(1);
  });

  it('refuses changing the code once the Area is used', async () => {
    await expectDbError(
      asAdmin((c) => c.query("UPDATE area SET code = 'NEWCODE' WHERE id = $1", [fx.sb.id])),
      '23000',
      /locked after first use/,
    );
  });

  it('refuses deleting an Area in use, for the API role (ADR-014 grants DELETE) and the owner', async () => {
    await expectDbError(
      asAdmin((c) => c.query('DELETE FROM area WHERE id = $1', [fx.sb.id])),
      '23000',
      /retire it instead/,
    );
    const owner = await connect(urls().migrator);
    try {
      await expectDbError(
        owner.query('DELETE FROM area WHERE id = $1', [fx.sb.id]),
        '23000',
        /retire it instead/,
      );
    } finally {
      await owner.end();
    }
  });

  it('retire works, and a retired Area accepts no new Lots', async () => {
    await asAdmin(async (c) => {
      const r = await c.query("UPDATE area SET status = 'retired' WHERE id = $1", [fx.sb.id]);
      expect(r.rowCount).toBe(1);
      await expectDbError(
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          `${fx.sb.code}-LOT-5555`,
          fx.sb.id,
          fx.users.sbOperator,
        ]),
        '23514',
        /AREA_RETIRED/,
      );
    });
  });
});

describe('invariant 6: rule changes apply forward only', () => {
  it('bumps rules_version on a rule change, not on a rename, and new versions record it', async () => {
    const owner = await connect(urls().migrator);
    try {
      const before = await owner.query<{ rules_version: number }>(
        'SELECT rules_version FROM area WHERE id = $1',
        [fx.gr.id],
      );
      const v0 = before.rows[0]!.rules_version;

      await asRole(
        urls().api,
        { userId: fx.users.sbAdmin },
        async (c) => {
          await c.query("UPDATE area SET name_en = 'Grinding line' WHERE id = $1", [fx.gr.id]);
          await c.query('UPDATE area SET min_photos = 2 WHERE id = $1', [fx.gr.id]);
        },
        { commit: true },
      );

      const after = await owner.query<{ rules_version: number }>(
        'SELECT rules_version FROM area WHERE id = $1',
        [fx.gr.id],
      );
      expect(after.rows[0]!.rules_version).toBe(v0 + 1);

      // The earlier version keeps the rules it was saved under.
      const old = await owner.query<{ area_rules_version: number }>(
        'SELECT area_rules_version FROM version WHERE id = $1',
        [fx.grLot.versionId],
      );
      expect(old.rows[0]!.area_rules_version).toBe(v0);

      // A new save records the new rules version, whatever the caller sends.
      const newVersion = await asRole(urls().api, { userId: fx.users.grOperator }, async (c) => {
        const p1 = await insertPhoto(
          c,
          fx.grLot.recordId,
          fx.gr.code,
          fx.grLot.lotNo,
          fx.users.grOperator,
        );
        const vid = await insertVersion(
          c,
          fx.grLot.recordId,
          2,
          [p1, ...fx.grLot.photoIds],
          fx.users.grOperator,
          'retake',
        );
        return (
          await c.query<{ area_rules_version: number }>(
            'SELECT area_rules_version FROM version WHERE id = $1',
            [vid],
          )
        ).rows[0]!.area_rules_version;
      });
      expect(newVersion).toBe(v0 + 1);
    } finally {
      await owner.end();
    }
  });
});

describe('audit trail on master data and permissions (SEC-13)', () => {
  it('records who changed an Area and a user assignment, with before/after', async () => {
    await asRole(
      urls().api,
      { userId: fx.users.sbAdmin },
      async (c) => {
        await c.query("UPDATE area SET name_th = 'ถุงเล็ก (ใหม่)' WHERE id = $1", [fx.gr.id]);
        await c.query(
          "INSERT INTO user_area (user_id, area_id, role) VALUES ($1, $2, 'supervisor')",
          [fx.users.qa, fx.gr.id],
        );
        await c.query(
          "DELETE FROM user_area WHERE user_id = $1 AND area_id = $2 AND role = 'supervisor'",
          [fx.users.qa, fx.gr.id],
        );
      },
      { commit: true },
    );

    const rows = await asRole(
      urls().api,
      { userId: fx.users.sbAdmin },
      async (c) =>
        (
          await c.query<{
            entity: string;
            action: string;
            actor_id: string;
            before: unknown;
            after: unknown;
          }>(
            `SELECT entity, action, actor_id, before, after FROM audit_log
           WHERE entity_id = $1 AND actor_id = $2 ORDER BY at, id`,
            [fx.gr.id, fx.users.sbAdmin],
          )
        ).rows,
    );
    const actions = rows.map((r) => `${r.entity}:${r.action}`);
    expect(actions).toEqual(
      expect.arrayContaining(['area:update', 'user_area:insert', 'user_area:delete']),
    );
    const rename = rows.find(
      (r) => r.entity === 'area' && (r.after as { name_th?: string }).name_th === 'ถุงเล็ก (ใหม่)',
    );
    expect(rename?.before).toBeTruthy();
  });
});

describe('Lot and version invariants (1, 2, 3)', () => {
  it('stores lot_no only in normalised form', async () => {
    // As the GR operator so RLS passes and the CHECK constraint is what refuses it.
    await expectDbError(
      asRole(urls().api, { userId: fx.users.grOperator }, (c) =>
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          ' lower-0001 ',
          fx.gr.id,
          fx.users.grOperator,
        ]),
      ),
      '23514',
    );
  });

  it('keeps lot_no globally unique across Areas', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.grOperator }, (c) =>
        c.query('INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3)', [
          fx.sbLot.lotNo,
          fx.gr.id,
          fx.users.grOperator,
        ]),
      ),
      '23505',
    );
  });

  it('fixes area_id at creation, even for the owner', async () => {
    const owner = await connect(urls().migrator);
    try {
      await expectDbError(
        owner.query('UPDATE evidence_record SET area_id = $2 WHERE id = $1', [
          fx.grLot.recordId,
          fx.sb.id,
        ]),
        '23000',
        /fixed when the record is created/,
      );
    } finally {
      await owner.end();
    }
  });

  it('rejects a version number that is not current + 1 (stale expectedVersion)', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.grOperator }, (c) =>
        insertVersion(c, fx.grLot.recordId, 1, fx.grLot.photoIds, fx.users.grOperator),
      ),
      '40001',
      /VERSION_CONFLICT/,
    );
  });

  it('rejects advancing the record without inserting the version, or by more than one', async () => {
    await expectDbError(
      asRole(urls().api, { userId: fx.users.grOperator }, (c) =>
        c.query(
          'UPDATE evidence_record SET current_version_no = current_version_no + 1 WHERE id = $1',
          [fx.grLot.recordId],
        ),
      ),
      '23503',
    );
    await expectDbError(
      asRole(urls().api, { userId: fx.users.grOperator }, (c) =>
        c.query(
          'UPDATE evidence_record SET current_version_no = current_version_no + 2 WHERE id = $1',
          [fx.grLot.recordId],
        ),
      ),
      '23514',
    );
  });

  it('two saves with the same expectedVersion: exactly one wins (DB basis for the API 409)', async () => {
    const a = await connect(urls().api);
    const b = await connect(urls().api);
    try {
      for (const c of [a, b]) {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.user_id', $1, true)", [fx.users.sbOperator]);
      }
      // Both phones loaded the Lot at version 1 (expectedVersion = 1) ...
      const read = async (c: typeof a) =>
        (
          await c.query<{ current_version_no: number }>(
            'SELECT current_version_no FROM evidence_record WHERE id = $1',
            [fx.sbLot.recordId],
          )
        ).rows[0]!.current_version_no;
      expect(await read(a)).toBe(1);
      expect(await read(b)).toBe(1);

      // ... A saves v2 and commits first ...
      await insertVersion(a, fx.sbLot.recordId, 2, fx.sbLot.photoIds, fx.users.sbOperator, 'A');
      await a.query('COMMIT');

      // ... so B's v2 is refused by the database even if the API check were skipped.
      await expectDbError(
        insertVersion(b, fx.sbLot.recordId, 2, fx.sbLot.photoIds, fx.users.sbOperator, 'B'),
        '40001',
        /VERSION_CONFLICT/,
      );

      const versions = await asRole(
        urls().api,
        { userId: fx.users.sbOperator },
        async (c) =>
          (
            await c.query<{ version_no: number; reason: string | null }>(
              'SELECT version_no, reason FROM version WHERE record_id = $1 ORDER BY version_no',
              [fx.sbLot.recordId],
            )
          ).rows,
      );
      expect(versions).toEqual([
        { version_no: 1, reason: null },
        { version_no: 2, reason: 'A' },
      ]);
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
      await a.end();
      await b.end();
    }
  });
});

describe('pending-photo cleanup (section 5; full job is test 12 in M7)', () => {
  it('purges only pending, unreferenced photos older than 24 h', async () => {
    const owner = await connect(urls().migrator);
    let oldPending: string, youngPending: string;
    try {
      const common = [fx.grLot.recordId, fx.gr.code, fx.grLot.lotNo, fx.users.grOperator] as const;
      oldPending = await insertPhoto(owner, ...common, {
        confirm: false,
        createdAt: '2020-01-01T00:00:00Z',
      });
      youngPending = await insertPhoto(owner, ...common, { confirm: false });
    } finally {
      await owner.end();
    }

    const purged = await asRole(
      urls().api,
      { userId: fx.users.grOperator },
      async (c) =>
        (
          await c.query<{ id: string }>('SELECT purge_stale_pending_photos($1::uuid[]) AS id', [
            [oldPending, youngPending, fx.grLot.photoIds[0]],
          ])
        ).rows.map((r) => r.id),
      { commit: true },
    );
    expect(purged).toEqual([oldPending]);
  });
});
