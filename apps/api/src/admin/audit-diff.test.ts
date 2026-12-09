import { describe, expect, it } from 'vitest';
import { auditChanges } from './audit-diff.js';

const area = {
  id: 'a1',
  code: 'RP',
  name_th: 'รีแพ็ค',
  min_photos: 1,
  max_photos: 8,
  status: 'active',
  rules_version: 1,
  created_at: 't0',
  updated_at: 't0',
};

describe('auditChanges', () => {
  it('lists every value of an insert as new, without bookkeeping columns', () => {
    const c = auditChanges(null, area);
    expect(c.map((x) => x.field)).toEqual([
      'code',
      'max_photos',
      'min_photos',
      'name_th',
      'rules_version',
      'status',
    ]);
    expect(c.every((x) => x.before === null)).toBe(true);
  });

  it('lists only what an update changed', () => {
    const after = { ...area, max_photos: 10, rules_version: 2, updated_at: 't1' };
    expect(auditChanges(area, after)).toEqual([
      { field: 'max_photos', before: 8, after: 10 },
      { field: 'rules_version', before: 1, after: 2 },
    ]);
  });

  it('lists every value of a delete as removed', () => {
    const c = auditChanges({ user_id: 'u1', area_id: 'a1', role: 'operator' }, null);
    expect(c).toContainEqual({ field: 'role', before: 'operator', after: null });
  });

  it('copes with non-object JSON', () => {
    expect(auditChanges('x', [1])).toEqual([]);
  });
});
