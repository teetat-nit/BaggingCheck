import { describe, expect, it, vi } from 'vitest';
import type { AreaContext } from '../areas/area-access.js';
import type { Principal } from '../auth/principal.js';
import { DomainError } from '../common/http/domain-error.js';
import type { PrismaService } from '../common/prisma/prisma.service.js';
import { MemoryObjectStore } from '../storage/memory-object-store.js';
import { mapLimit, ReportsService } from './reports.service.js';

const p: Principal = {
  userId: '01890000-0000-7000-8000-000000000001',
  provider: 'local',
  roles: ['Supervisor'],
  allAreas: false,
  displayName: 'Sup',
  sessionId: undefined,
  mustChangePassword: false,
};
const area: AreaContext = {
  id: 'a1',
  code: 'SB',
  status: 'active',
  roles: ['supervisor'],
  viaAllAreas: false,
};
const record = {
  id: 'r1',
  lotNo: 'SB-2026-0001',
  currentVersionNo: 2,
  area: { id: 'a1', code: 'SB' },
};
const at = new Date('2026-12-04T03:00:00Z');
const photo = (id: string, key: string) => ({
  id,
  s3Key: key,
  contentType: 'image/jpeg',
  width: 1600,
  height: 1200,
  takenAt: at,
  createdAt: at,
  sha256: 'h',
  bytes: 3,
});
const version2 = {
  versionNo: 2,
  createdAt: at,
  reason: 'retake, blurry',
  areaRulesVersion: 1,
  photoCount: 2,
  creator: { id: 'u1', displayName: '=Operator A' },
  photos: [
    { position: 0, photo: photo('p1', 'photos/SB/SB-2026-0001/p1.jpg') },
    { position: 1, photo: photo('p2', 'photos/SB/SB-2026-0001/p2.jpg') },
  ],
};

const setup = (tx: Record<string, unknown>) => {
  const prisma = {
    withRls: vi.fn((_ctx: unknown, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaService;
  const store = new MemoryObjectStore();
  return { svc: new ReportsService(prisma, store), store };
};

const txWith = (opts: { record?: unknown; version?: unknown; versions?: unknown[] }) => ({
  evidenceRecord: { findUnique: vi.fn().mockResolvedValue(opts.record ?? null) },
  version: {
    findUnique: vi.fn().mockResolvedValue(opts.version ?? null),
    findMany: vi.fn().mockResolvedValue(opts.versions ?? []),
  },
});

describe('ReportsService', () => {
  it('answers LOT_NOT_FOUND for an unknown or never-saved Lot', async () => {
    const { svc } = setup(txWith({ record: { ...record, currentVersionNo: 0 } }));
    await expect(svc.history(p, null, 'SB-X')).rejects.toMatchObject({ code: 'LOT_NOT_FOUND' });
    await expect(svc.history(p, area, 'SB-X')).rejects.toMatchObject({ code: 'LOT_NOT_FOUND' });
    await expect(svc.version(p, null, 'SB-X', 1)).rejects.toMatchObject({ code: 'LOT_NOT_FOUND' });
    await expect(svc.export(p, null, 'SB-X', undefined)).rejects.toMatchObject({
      code: 'LOT_NOT_FOUND',
    });
  });

  it('lists history newest first with +added / −removed', async () => {
    const { svc } = setup(
      txWith({
        record,
        versions: [
          { ...version2, photos: [{ photoId: 'p2' }, { photoId: 'p3' }] },
          {
            ...version2,
            versionNo: 1,
            reason: null,
            photos: [{ photoId: 'p1' }, { photoId: 'p2' }],
          },
        ],
      }),
    );
    const h = await svc.history(p, area, 'SB-2026-0001');
    expect(h.currentVersionNo).toBe(2);
    expect(h.versions.map((v) => [v.versionNo, v.added, v.removed])).toEqual([
      [2, 1, 1],
      [1, 2, 0],
    ]);
  });

  it('returns one version with view URLs, or NOT_FOUND', async () => {
    const { svc } = setup(txWith({ record, version: version2 }));
    const v = await svc.version(p, area, 'SB-2026-0001', 2);
    expect(v.version.photos.map((x) => x.url)).toEqual([
      'memory://get/photos/SB/SB-2026-0001/p1.jpg',
      'memory://get/photos/SB/SB-2026-0001/p2.jpg',
    ]);
    const { svc: none } = setup(txWith({ record }));
    await expect(none.version(p, area, 'SB-2026-0001', 9)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('zips the version with a manifest under exports/ and a named download URL', async () => {
    const { svc, store } = setup(txWith({ record, version: version2 }));
    await store.put('photos/SB/SB-2026-0001/p1.jpg', new Uint8Array([0xff, 0xd8, 1]), 'image/jpeg');
    await store.put('photos/SB/SB-2026-0001/p2.jpg', new Uint8Array([0xff, 0xd8, 2]), 'image/jpeg');

    const out = await svc.export(p, area, 'SB-2026-0001', undefined);
    expect(out).toMatchObject({ fileName: 'SB-2026-0001_v2.zip', versionNo: 2, photoCount: 2 });
    const key = /^memory:\/\/get\/(exports\/SB\/SB-2026-0001\/[0-9a-f-]+\.zip)\?download=/.exec(
      out.url,
    )?.[1];
    expect(key).toBeDefined();
    const zip = Buffer.from((await store.get(key!))!);
    const text = zip.toString('latin1');
    expect(text).toContain('SB-2026-0001_v2_01.jpg');
    expect(text).toContain('SB-2026-0001_v2_02.jpg');
    expect(text).toContain('manifest.csv');
    // Formula-looking names are neutralised in the manifest.
    expect(zip.toString('utf8')).toContain("'=Operator A");
  });

  it('fails loudly when a confirmed photo is missing from storage', async () => {
    const { svc } = setup(txWith({ record, version: version2 }));
    await expect(svc.export(p, area, 'SB-2026-0001', 2)).rejects.toBeInstanceOf(DomainError);
  });
});

describe('mapLimit', () => {
  it('keeps input order and never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, n));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBe(2);
  });
});
