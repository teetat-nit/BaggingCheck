import { describe, expect, it } from 'vitest';
import { checkAreaRules, DEFAULT_AREA_RULES } from './area.js';

const rules = { minPhotos: 2, maxPhotos: 4, reasonRequiredOnUpdate: true };

describe('checkAreaRules', () => {
  it('passes a first save within limits without a reason', () => {
    expect(checkAreaRules(rules, { photoCount: 2, isUpdate: false })).toBeNull();
  });

  it('enforces min and max photos', () => {
    expect(checkAreaRules(rules, { photoCount: 1, isUpdate: false })).toBe('RULE_MIN_PHOTOS');
    expect(checkAreaRules(rules, { photoCount: 5, isUpdate: false })).toBe('RULE_MAX_PHOTOS');
  });

  it('requires a non-blank reason on update when the Area says so', () => {
    expect(checkAreaRules(rules, { photoCount: 3, isUpdate: true })).toBe('REASON_REQUIRED');
    expect(checkAreaRules(rules, { photoCount: 3, isUpdate: true, reason: '   ' })).toBe(
      'REASON_REQUIRED',
    );
    expect(checkAreaRules(rules, { photoCount: 3, isUpdate: true, reason: 'retake' })).toBeNull();
  });

  it('does not require a reason when the Area rule is off', () => {
    const relaxed = { ...rules, reasonRequiredOnUpdate: false };
    expect(checkAreaRules(relaxed, { photoCount: 3, isUpdate: true })).toBeNull();
  });

  it('ships safe defaults (D5)', () => {
    expect(DEFAULT_AREA_RULES).toEqual({
      minPhotos: 1,
      maxPhotos: 10,
      reasonRequiredOnUpdate: true,
    });
  });
});
