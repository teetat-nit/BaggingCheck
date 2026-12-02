import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy, normalizeUsername, USERNAME_PATTERN } from './auth.js';

describe('username rule', () => {
  it('normalises and validates', () => {
    expect(normalizeUsername('  SB.Operator ')).toBe('sb.operator');
    expect(USERNAME_PATTERN.test('emp-10234')).toBe(true);
    expect(USERNAME_PATTERN.test('ab')).toBe(false);
    expect(USERNAME_PATTERN.test('.hidden')).toBe(false);
    expect(USERNAME_PATTERN.test('a b c')).toBe(false);
  });
});

describe('password policy', () => {
  it('requires 10 to 128 characters, counted as code points', () => {
    expect(checkPasswordPolicy('short')).toBe('too_short');
    expect(checkPasswordPolicy('x'.repeat(129))).toBe('too_long');
    expect(checkPasswordPolicy('correct horse')).toBeNull();
    expect(checkPasswordPolicy('รหัสผ่านยาวพอ')).toBeNull();
  });

  it('rejects passwords containing the username or equal to the current one', () => {
    expect(checkPasswordPolicy('xx-SB.OPERATOR-xx', { username: 'sb.operator' })).toBe(
      'contains_username',
    );
    expect(checkPasswordPolicy('same-password-1', { currentPassword: 'same-password-1' })).toBe(
      'same_as_current',
    );
  });
});
