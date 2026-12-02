import { randomBytes, scrypt, type ScryptOptions, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing with Node's built-in scrypt (no native dependency to patch or bundle).
 * Parameters follow OWASP's scrypt guidance (N=2^16, r=8, p=2 ≈ 64 MiB, ~0.1–0.2 s on a
 * 1024 MB arm64 Lambda). They are stored in each hash, so they can be raised later and old
 * hashes are upgraded on the next successful login (`needsRehash`).
 *
 * Format: $scrypt$N=65536,r=8,p=2$<salt base64>$<hash base64>
 */
export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 2 ** 16, r: 8, p: 2 };
const KEY_LENGTH = 32;
const SALT_BYTES = 16;
const FORMAT = /^\$scrypt\$N=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/;

const derive = (password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const options: ScryptOptions = {
      N: params.N,
      r: params.r,
      p: params.p,
      // 128 * N * r * p bytes plus headroom.
      maxmem: 256 * params.N * params.r * params.p,
    };
    // NFKC so the same Thai/visually-identical input always hashes the same.
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });

export class PasswordHasher {
  private dummyHash: Promise<string> | undefined;

  constructor(private readonly params: ScryptParams = DEFAULT_SCRYPT_PARAMS) {}

  async hash(password: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const key = await derive(password, salt, this.params);
    const { N, r, p } = this.params;
    return `$scrypt$N=${N},r=${r},p=${p}$${salt.toString('base64')}$${key.toString('base64')}`;
  }

  async verify(password: string, encoded: string): Promise<boolean> {
    const m = FORMAT.exec(encoded);
    if (!m) return false;
    const [, n, r, p, saltB64, keyB64] = m as unknown as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const expected = Buffer.from(keyB64, 'base64');
    const actual = await derive(password, Buffer.from(saltB64, 'base64'), {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  needsRehash(encoded: string): boolean {
    const m = FORMAT.exec(encoded);
    if (!m) return true;
    return (
      Number(m[1]) !== this.params.N ||
      Number(m[2]) !== this.params.r ||
      Number(m[3]) !== this.params.p
    );
  }

  /**
   * Burns the same time as a real check when the username does not exist, so response time
   * does not reveal which usernames are valid.
   */
  async verifyDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash('dummy-password-for-timing');
    await this.verify(password, await this.dummyHash);
  }
}
