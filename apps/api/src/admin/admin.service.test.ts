import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '../auth/principal.js';
import type { PrismaService } from '../common/prisma/prisma.service.js';
import { AdminService } from './admin.service.js';

const p: Principal = {
  userId: '01890000-0000-7000-8000-000000000009',
  provider: 'local',
  roles: ['AreaAdmin'],
  allAreas: false,
  displayName: 'Admin',
  sessionId: undefined,
  mustChangePassword: false,
};
const t = new Date('2026-12-04T00:00:00Z');
const areaRow = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  code: 'RP',
  nameTh: 'รีแพ็ค',
  nameEn: 'Repack',
  status: 'active',
  minPhotos: 1,
  maxPhotos: 8,
  reasonRequiredOnUpdate: true,
  rulesVersion: 1,
  createdAt: t,
  updatedAt: t,
  _count: { records: 0 },
  ...over,
});

const dbError = (code: string) => Object.assign(new Error(code), { code });

const setup = (tx: Record<string, unknown>) => {
  const withRls = vi.fn((_ctx: unknown, fn: (x: unknown) => Promise<unknown>) => fn(tx));
  return { svc: new AdminService({ withRls } as unknown as PrismaService), withRls };
};

const baseTx = (area = areaRow()) => ({
  $queryRaw: vi.fn().mockResolvedValue([{ locked: 1 }]),
  area: {
    findUnique: vi.fn().mockResolvedValue(area),
    findUniqueOrThrow: vi.fn().mockResolvedValue(area),
    create: vi.fn().mockResolvedValue(area),
    update: vi.fn().mockResolvedValue(area),
    delete: vi.fn().mockResolvedValue(area),
    findMany: vi.fn().mockResolvedValue([area]),
  },
  userArea: {
    create: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
  },
  userAppRole: { createMany: vi.fn() },
  appUser: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
  auditLog: { findMany: vi.fn().mockResolvedValue([]) },
});

const create = {
  code: ' rp ',
  nameTh: 'รีแพ็ค',
  nameEn: 'Repack',
  minPhotos: 1,
  maxPhotos: 8,
  reasonRequiredOnUpdate: true,
};

describe('AdminService areas', () => {
  it('creates an Area with a normalised code and makes the creator its admin', async () => {
    const tx = baseTx();
    const { svc } = setup(tx);
    const out = await svc.createArea(p, create);
    expect(tx.area.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ code: 'RP' }) as unknown,
    });
    expect(tx.userArea.create).toHaveBeenCalledWith({
      data: { userId: p.userId, areaId: 'a1', role: 'area_admin' },
    });
    expect(out).toMatchObject({ code: 'RP', lotCount: 0 });
  });

  it('refuses invalid input before touching the DB', async () => {
    const { svc, withRls } = setup(baseTx());
    await expect(svc.createArea(p, { ...create, minPhotos: 9 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      extensions: { problems: ['min_above_max'] },
    });
    await expect(svc.createArea(p, { ...create, code: 'R' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(withRls).not.toHaveBeenCalled();
  });

  it('maps a duplicate code to AREA_CODE_TAKEN', async () => {
    const tx = baseTx();
    tx.area.create.mockRejectedValue(dbError('23505'));
    await expect(setup(tx).svc.createArea(p, create)).rejects.toMatchObject({
      code: 'AREA_CODE_TAKEN',
    });
  });

  it('locks the code of an Area in use but lets names and rules change', async () => {
    const tx = baseTx(areaRow({ _count: { records: 3 } }));
    const { svc } = setup(tx);
    await expect(svc.updateArea(p, 'a1', { code: 'RX' })).rejects.toMatchObject({
      code: 'AREA_CODE_LOCKED',
    });
    await svc.updateArea(p, 'a1', { code: 'rp', maxPhotos: 10, status: 'retired' });
    expect(tx.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: expect.objectContaining({ code: 'RP', maxPhotos: 10, status: 'retired' }) as unknown,
    });
  });

  it('checks min ≤ max against the merged Area', async () => {
    const { svc } = setup(baseTx());
    await expect(svc.updateArea(p, 'a1', { minPhotos: 9 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('maps a DB-level lock (race with a first save) to AREA_CODE_LOCKED', async () => {
    const tx = baseTx();
    tx.area.update.mockRejectedValue(dbError('23000'));
    await expect(setup(tx).svc.updateArea(p, 'a1', { code: 'RX' })).rejects.toMatchObject({
      code: 'AREA_CODE_LOCKED',
    });
  });

  it('answers NOT_FOUND for an Area that disappeared', async () => {
    const tx = baseTx();
    tx.area.findUnique.mockResolvedValue(null);
    await expect(setup(tx).svc.updateArea(p, 'a1', {})).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('deletes only an unused Area (roles first), otherwise AREA_IN_USE', async () => {
    const unused = baseTx();
    await setup(unused).svc.deleteArea(p, 'a1');
    expect(unused.userArea.deleteMany).toHaveBeenCalledWith({ where: { areaId: 'a1' } });
    expect(unused.area.delete).toHaveBeenCalledWith({ where: { id: 'a1' } });

    const used = baseTx(areaRow({ _count: { records: 1 } }));
    await expect(setup(used).svc.deleteArea(p, 'a1')).rejects.toMatchObject({
      code: 'AREA_IN_USE',
    });
    expect(used.area.delete).not.toHaveBeenCalled();

    const raced = baseTx();
    raced.area.delete.mockRejectedValue(dbError('23503'));
    await expect(setup(raced).svc.deleteArea(p, 'a1')).rejects.toMatchObject({
      code: 'AREA_IN_USE',
    });
  });

  it('lists the Areas I administer', async () => {
    const tx = baseTx();
    const out = await setup(tx).svc.listAreas(p);
    expect(tx.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { users: { some: { userId: p.userId, role: 'area_admin' } } },
      }),
    );
    expect(out.areas).toHaveLength(1);
  });
});

describe('AdminService roles', () => {
  it('assigns idempotently and grants the matching app role', async () => {
    const tx = baseTx();
    tx.appUser.findUnique.mockResolvedValue({ isActive: true });
    tx.userArea.findMany.mockResolvedValue([
      {
        userId: 'u2',
        role: 'supervisor',
        createdAt: t,
        user: { displayName: 'Sup K', localCredential: { username: 'sup.k' } },
      },
    ]);
    const out = await setup(tx).svc.assign(p, 'a1', 'u2', 'supervisor');
    expect(tx.userArea.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'u2', areaId: 'a1', role: 'supervisor' }],
      skipDuplicates: true,
    });
    expect(tx.userAppRole.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'u2', role: 'Supervisor' }],
      skipDuplicates: true,
    });
    expect(out.assignments).toEqual([
      expect.objectContaining({ userId: 'u2', username: 'sup.k', role: 'supervisor' }),
    ]);
  });

  it('refuses unknown and disabled users', async () => {
    const tx = baseTx();
    tx.appUser.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ isActive: false });
    const { svc } = setup(tx);
    await expect(svc.assign(p, 'a1', 'u2', 'operator')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(svc.assign(p, 'a1', 'u2', 'operator')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(tx.userArea.createMany).not.toHaveBeenCalled();
  });

  it('removes one role only', async () => {
    const tx = baseTx();
    await setup(tx).svc.unassign(p, 'a1', 'u2', 'operator');
    expect(tx.userArea.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u2', areaId: 'a1', role: 'operator' },
    });
  });

  it('lists users without email', async () => {
    const tx = baseTx();
    tx.appUser.findMany.mockResolvedValue([
      {
        id: 'u2',
        displayName: 'Op',
        isActive: true,
        localCredential: null,
        appRoles: [{ role: 'Supervisor' }, { role: 'Operator' }],
      },
    ]);
    const out = await setup(tx).svc.listUsers(p);
    expect(out.users).toEqual([
      {
        id: 'u2',
        displayName: 'Op',
        username: null,
        isActive: true,
        appRoles: ['Operator', 'Supervisor'],
      },
    ]);
  });
});

describe('AdminService audit', () => {
  it('names whose role changed and hides the ids already in the entry', async () => {
    const tx = baseTx();
    tx.auditLog.findMany.mockResolvedValue([
      {
        id: 'e2',
        at: t,
        actor: { id: p.userId, displayName: 'Admin' },
        entity: 'user_area',
        entityId: 'a1',
        action: 'insert',
        before: null,
        after: { user_id: 'u2', area_id: 'a1', role: 'operator', created_at: 'x' },
      },
      {
        id: 'e1',
        at: t,
        actor: null,
        entity: 'area',
        entityId: 'a1',
        action: 'update',
        before: { max_photos: 8 },
        after: { max_photos: 10 },
      },
    ]);
    tx.appUser.findMany.mockResolvedValue([{ id: 'u2', displayName: 'Operator B' }]);
    const out = await setup(tx).svc.audit(p, 'a1', undefined);
    expect(tx.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { entityId: 'a1', entity: { in: ['area', 'user_area'] } },
      }),
    );
    expect(out.entries[0]).toMatchObject({
      subject: { id: 'u2', displayName: 'Operator B' },
      changes: [{ field: 'role', before: null, after: 'operator' }],
    });
    expect(out.entries[1]).toMatchObject({
      actor: null,
      subject: null,
      changes: [{ field: 'max_photos', before: 8, after: 10 }],
    });
  });
});
