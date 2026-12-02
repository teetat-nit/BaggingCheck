import { createHash, randomInt } from 'node:crypto';
import pg from 'pg';
import { expect, inject } from 'vitest';
import { uuidv7 } from '../../src/common/ids.js';

export const urls = () => inject('db');

export const connect = async (url: string): Promise<pg.Client> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
};

export interface Ctx {
  userId?: string;
  allAreas?: boolean;
}

/**
 * Runs `fn` in a transaction as the given DB role with the RLS context the API would set.
 * Rolls back unless `commit` is true, so tests do not leak state into each other.
 */
export const asRole = async <T>(
  url: string,
  ctx: Ctx,
  fn: (c: pg.Client) => Promise<T>,
  opts: { commit?: boolean } = {},
): Promise<T> => {
  const c = await connect(url);
  try {
    await c.query('BEGIN');
    await c.query(
      "SELECT set_config('app.user_id', $1, true), set_config('app.all_areas', $2, true)",
      [ctx.userId ?? '', ctx.allAreas ? 'true' : 'false'],
    );
    const out = await fn(c);
    await c.query(opts.commit ? 'COMMIT' : 'ROLLBACK');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
};

/** Asserts the DB refused the statement with the given SQLSTATE (and optional message). */
export const expectDbError = async (p: Promise<unknown>, sqlstate: string, message?: RegExp) => {
  const err = await p.then(
    () => {
      throw new Error(`expected SQLSTATE ${sqlstate}, but the statement succeeded`);
    },
    (e: unknown) => e as { code?: string; message?: string },
  );
  expect(err.code, err.message).toBe(sqlstate);
  if (message) expect(err.message).toMatch(message);
};

const tag = (): string =>
  Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');

const sha = (s: string) => createHash('sha256').update(s).digest('base64');

export interface AreaFx {
  id: string;
  code: string;
}
export interface LotFx {
  recordId: string;
  lotNo: string;
  versionId: string;
  photoIds: string[];
}
export interface Fixture {
  sb: AreaFx;
  gr: AreaFx;
  users: {
    sbOperator: string;
    sbSupervisor: string;
    sbAdmin: string;
    grOperator: string;
    qa: string;
  };
  sbLot: LotFx;
  grLot: LotFx;
}

const insertUser = async (c: pg.Client, name: string): Promise<string> => {
  const r = await c.query<{ id: string }>(
    'INSERT INTO app_user (entra_oid, display_name) VALUES (gen_random_uuid(), $1) RETURNING id',
    [name],
  );
  return r.rows[0]!.id;
};

export const insertPhoto = async (
  c: pg.Client,
  recordId: string,
  areaCode: string,
  lotNo: string,
  uploadedBy: string,
  opts: { confirm?: boolean; createdAt?: string } = {},
): Promise<string> => {
  const id = uuidv7();
  const key = `photos/${areaCode}/${lotNo}/${id}.jpg`;
  await c.query(
    `INSERT INTO photo (id, record_id, s3_key, sha256, bytes, content_type, uploaded_by${opts.createdAt ? ', created_at' : ''})
     VALUES ($1, $2, $3, $4, 300000, 'image/jpeg', $5${opts.createdAt ? ', $6' : ''})`,
    [id, recordId, key, sha(key), uploadedBy, ...(opts.createdAt ? [opts.createdAt] : [])],
  );
  if (opts.confirm !== false) {
    await c.query("UPDATE photo SET status = 'confirmed' WHERE id = $1", [id]);
  }
  return id;
};

/** Inserts version n+1 the way the API will (section 4 transaction, steps 5). */
export const insertVersion = async (
  c: pg.Client,
  recordId: string,
  versionNo: number,
  photoIds: string[],
  createdBy: string,
  reason: string | null = null,
): Promise<string> => {
  const v = await c.query<{ id: string }>(
    `INSERT INTO version (record_id, version_no, photo_count, reason, area_rules_version, created_by)
     VALUES ($1, $2, $3, $4, 0, $5) RETURNING id`,
    [recordId, versionNo, photoIds.length, reason, createdBy],
  );
  const versionId = v.rows[0]!.id;
  for (const [i, pid] of photoIds.entries()) {
    await c.query(
      'INSERT INTO version_photo (version_id, photo_id, position) VALUES ($1, $2, $3)',
      [versionId, pid, i],
    );
  }
  await c.query('UPDATE evidence_record SET current_version_no = $2 WHERE id = $1', [
    recordId,
    versionNo,
  ]);
  return versionId;
};

const insertLot = async (c: pg.Client, area: AreaFx, operator: string): Promise<LotFx> => {
  const lotNo = `${area.code}-LOT-0001`;
  const r = await c.query<{ id: string }>(
    'INSERT INTO evidence_record (lot_no, area_id, created_by) VALUES ($1, $2, $3) RETURNING id',
    [lotNo, area.id, operator],
  );
  const recordId = r.rows[0]!.id;
  const photoIds = [
    await insertPhoto(c, recordId, area.code, lotNo, operator),
    await insertPhoto(c, recordId, area.code, lotNo, operator),
  ];
  const versionId = await insertVersion(c, recordId, 1, photoIds, operator);
  return { recordId, lotNo, versionId, photoIds };
};

/**
 * Two Areas (SB-like and GR-like, unique codes per call so test files never collide), users
 * in each role, and one saved Lot per Area. Created as the owner (bypasses RLS).
 */
export const createFixture = async (): Promise<Fixture> => {
  const c = await connect(urls().migrator);
  try {
    const t = tag();
    const mkArea = async (prefix: string, name: string): Promise<AreaFx> => {
      const code = `${prefix}${t}`;
      const r = await c.query<{ id: string }>(
        'INSERT INTO area (code, name_th, name_en) VALUES ($1, $2, $2) RETURNING id',
        [code, name],
      );
      return { id: r.rows[0]!.id, code };
    };
    const sb = await mkArea('S', 'Small bag');
    const gr = await mkArea('G', 'Grinding');

    const users = {
      sbOperator: await insertUser(c, 'SB operator'),
      sbSupervisor: await insertUser(c, 'SB supervisor'),
      sbAdmin: await insertUser(c, 'SB admin'),
      grOperator: await insertUser(c, 'GR operator'),
      qa: await insertUser(c, 'QA'),
    };
    const assign = (u: string, a: string, role: string) =>
      c.query('INSERT INTO user_area (user_id, area_id, role) VALUES ($1, $2, $3)', [u, a, role]);
    await assign(users.sbOperator, sb.id, 'operator');
    await assign(users.sbSupervisor, sb.id, 'supervisor');
    await assign(users.sbAdmin, sb.id, 'area_admin');
    await assign(users.grOperator, gr.id, 'operator');

    return {
      sb,
      gr,
      users,
      sbLot: await insertLot(c, sb, users.sbOperator),
      grLot: await insertLot(c, gr, users.grOperator),
    };
  } finally {
    await c.end();
  }
};
