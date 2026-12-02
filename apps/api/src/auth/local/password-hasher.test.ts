import { describe, expect, it } from 'vitest';
import { DEFAULT_SCRYPT_PARAMS, PasswordHasher } from './password-hasher.js';

// Small N keeps the unit test fast; production uses DEFAULT_SCRYPT_PARAMS.
const fast = new PasswordHasher({ N: 2 ** 10, r: 8, p: 1 });

describe('PasswordHasher', () => {
  it('hashes with a random salt and verifies', async () => {
    const a = await fast.hash('correct horse battery');
    const b = await fast.hash('correct horse battery');
    expect(a).toMatch(/^\$scrypt\$N=1024,r=8,p=1\$/);
    expect(a).not.toBe(b);
    expect(await fast.verify('correct horse battery', a)).toBe(true);
    expect(await fast.verify('correct horse batterY', a)).toBe(false);
  });

  it('treats Unicode-equivalent input the same (NFKC)', async () => {
    const h = await fast.hash('ｐａｓｓｗｏｒｄ-１２３');
    expect(await fast.verify('password-123', h)).toBe(true);
  });

  it('rejects malformed hashes instead of throwing', async () => {
    expect(await fast.verify('x', 'plaintext')).toBe(false);
    expect(await fast.verify('x', '$scrypt$N=1,r=1$bad')).toBe(false);
  });

  it('flags hashes made with old parameters for upgrade', async () => {
    const h = await fast.hash('some password');
    expect(fast.needsRehash(h)).toBe(false);
    expect(new PasswordHasher(DEFAULT_SCRYPT_PARAMS).needsRehash(h)).toBe(true);
    expect(fast.needsRehash('garbage')).toBe(true);
  });

  it('has a dummy check for unknown usernames', async () => {
    await expect(fast.verifyDummy('anything')).resolves.toBeUndefined();
  });

  it('uses OWASP-level defaults', () => {
    expect(DEFAULT_SCRYPT_PARAMS.N * DEFAULT_SCRYPT_PARAMS.r * 128).toBeGreaterThanOrEqual(
      64 * 1024 * 1024,
    );
  });
});
