import { describe, expect, it } from 'vitest';
import { checkAreaInput, normaliseAreaCode } from './admin.js';

const ok = { code: 'SB', nameTh: 'ถุงเล็ก', nameEn: 'Small bag', minPhotos: 1, maxPhotos: 10 };

describe('checkAreaInput', () => {
  it('accepts a valid Area', () => {
    expect(checkAreaInput(ok)).toEqual([]);
  });

  it('refuses a bad code, blank names and long names', () => {
    expect(checkAreaInput({ ...ok, code: 'S' })).toContain('code_format');
    expect(checkAreaInput({ ...ok, code: 'sb' })).toContain('code_format');
    expect(checkAreaInput({ ...ok, code: 'S-B' })).toContain('code_format');
    expect(checkAreaInput({ ...ok, nameTh: '  ' })).toContain('name_th_required');
    expect(checkAreaInput({ ...ok, nameEn: '' })).toContain('name_en_required');
    expect(checkAreaInput({ ...ok, nameEn: 'x'.repeat(101) })).toContain('name_too_long');
  });

  it('keeps photo limits whole, within 1–50 and min ≤ max', () => {
    expect(checkAreaInput({ ...ok, minPhotos: 0 })).toContain('min_photos_range');
    expect(checkAreaInput({ ...ok, minPhotos: 1.5 })).toContain('min_photos_range');
    expect(checkAreaInput({ ...ok, maxPhotos: 51 })).toContain('max_photos_range');
    expect(checkAreaInput({ ...ok, minPhotos: 5, maxPhotos: 4 })).toEqual(['min_above_max']);
  });
});

describe('normaliseAreaCode', () => {
  it('trims and upper-cases', () => {
    expect(normaliseAreaCode('  rp ')).toBe('RP');
  });
});
