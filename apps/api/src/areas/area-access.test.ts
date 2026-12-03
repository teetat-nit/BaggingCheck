import { describe, expect, it } from 'vitest';
import { type AreaDecisionInput, decideAreaAccess, type Membership } from './area-access.js';

const SB = 'aaaaaaaa-0000-7000-8000-000000000001';
const GR = 'aaaaaaaa-0000-7000-8000-000000000002';
const OLD = 'aaaaaaaa-0000-7000-8000-000000000003';

const sbOperator: Membership = { id: SB, code: 'SB', status: 'active', roles: ['operator'] };
const sbSupervisor: Membership = { id: SB, code: 'SB', status: 'active', roles: ['supervisor'] };
const sbAdmin: Membership = { id: SB, code: 'SB', status: 'active', roles: ['area_admin'] };
const oldOperator: Membership = {
  id: OLD,
  code: 'OLD',
  status: 'retired',
  roles: ['operator', 'area_admin'],
};

const base: AreaDecisionInput = {
  need: 'read',
  allAreas: false,
  requestedAreaId: undefined,
  lotAreaId: undefined,
  memberships: [sbOperator],
  targetInfo: undefined,
};
const decide = (o: Partial<AreaDecisionInput>) => decideAreaAccess({ ...base, ...o });

describe('decideAreaAccess', () => {
  describe('spec test 3: Lot in another Area', () => {
    it('an SB operator opening a GR Lot gets AREA_MISMATCH', () => {
      expect(decide({ lotAreaId: GR })).toEqual({
        ok: false,
        code: 'AREA_MISMATCH',
        reason: 'not_assigned',
      });
    });

    it('their own Lot is allowed, with their roles attached', () => {
      expect(decide({ lotAreaId: SB })).toEqual({
        ok: true,
        area: { id: SB, code: 'SB', status: 'active', roles: ['operator'], viaAllAreas: false },
      });
    });

    it('QA/CS reads any Area, flagged as all-Areas access', () => {
      const r = decide({
        allAreas: true,
        memberships: [],
        lotAreaId: GR,
        targetInfo: { id: GR, code: 'GR', status: 'active' },
      });
      expect(r).toMatchObject({ ok: true, area: { code: 'GR', roles: [], viaAllAreas: true } });
    });

    it('an unknown Lot passes for reads (handler returns 404) but never for writes', () => {
      expect(decide({ lotAreaId: null })).toEqual({ ok: true, area: null });
      expect(decide({ need: 'write', lotAreaId: null })).toMatchObject({
        ok: false,
        code: 'AREA_MISMATCH',
      });
    });
  });

  describe('spec test 4: client-sent areaId is checked, never trusted', () => {
    it('refuses an unassigned areaId', () => {
      expect(decide({ need: 'write', requestedAreaId: GR })).toMatchObject({
        ok: false,
        code: 'AREA_MISMATCH',
        reason: 'not_operator',
      });
    });

    it('refuses an areaId that differs from the Lot’s real Area, even if the user has both', () => {
      const both: Membership[] = [
        sbOperator,
        { id: GR, code: 'GR', status: 'active', roles: ['operator'] },
      ];
      expect(
        decide({ need: 'write', memberships: both, lotAreaId: GR, requestedAreaId: SB }),
      ).toEqual({
        ok: false,
        code: 'AREA_MISMATCH',
        reason: 'lot_in_other_area',
      });
    });

    it('allows a new Lot in the operator’s own Area', () => {
      expect(decide({ need: 'write', lotAreaId: null, requestedAreaId: SB })).toMatchObject({
        ok: true,
        area: { id: SB },
      });
    });

    it('refuses an Area id that does not exist, without saying so', () => {
      expect(decide({ requestedAreaId: GR, memberships: [] })).toMatchObject({
        ok: false,
        code: 'AREA_MISMATCH',
      });
      expect(decide({ requestedAreaId: GR, memberships: [], allAreas: true })).toMatchObject({
        ok: false,
        reason: 'unknown_area',
      });
    });
  });

  describe('role per need', () => {
    it('write needs the operator role in that Area', () => {
      expect(
        decide({ need: 'write', memberships: [sbSupervisor], requestedAreaId: SB }),
      ).toMatchObject({
        ok: false,
        reason: 'not_operator',
      });
    });

    it('QA/CS all-Areas access never grants write or admin', () => {
      const qa = {
        memberships: [],
        allAreas: true,
        targetInfo: { id: SB, code: 'SB', status: 'active' as const },
      };
      expect(decide({ ...qa, need: 'write', requestedAreaId: SB })).toMatchObject({ ok: false });
      expect(decide({ ...qa, need: 'admin', requestedAreaId: SB })).toMatchObject({ ok: false });
    });

    it('admin needs area_admin in that Area', () => {
      expect(decide({ need: 'admin', requestedAreaId: SB })).toMatchObject({
        ok: false,
        reason: 'not_area_admin',
      });
      expect(decide({ need: 'admin', memberships: [sbAdmin], requestedAreaId: SB })).toMatchObject({
        ok: true,
      });
    });
  });

  describe('retired Areas', () => {
    it('refuse new evidence with AREA_RETIRED, but stay readable and administrable', () => {
      const m = { memberships: [oldOperator], requestedAreaId: OLD };
      expect(decide({ ...m, need: 'write' })).toEqual({
        ok: false,
        code: 'AREA_RETIRED',
        reason: 'retired',
      });
      expect(decide({ ...m, need: 'read' })).toMatchObject({ ok: true });
      expect(decide({ ...m, need: 'admin' })).toMatchObject({ ok: true });
    });
  });
});
