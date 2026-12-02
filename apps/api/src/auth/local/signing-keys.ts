import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { calculateJwkThumbprint, exportJWK, type JWK } from 'jose';

/**
 * ES256 key pair for BagCheck-issued access tokens.
 *
 * Asymmetric on purpose: the public key can be published as a JWKS so another verifier
 * (e.g. an API Gateway JWT authorizer, M6) can check tokens without holding a secret.
 * In production the private key comes from Secrets Manager (config enforces it). In dev/test
 * an ephemeral key is generated at startup: access tokens die with the process, but sessions
 * survive (the refresh cookie is DB-backed), so a restart just triggers a silent refresh.
 */
export class LocalSigningKeys {
  private constructor(
    readonly privateKey: KeyObject,
    readonly publicKey: KeyObject,
    readonly kid: string,
    readonly publicJwk: JWK,
    readonly ephemeral: boolean,
  ) {}

  static async create(pem: string | undefined): Promise<LocalSigningKeys> {
    let privateKey: KeyObject;
    if (pem) {
      privateKey = createPrivateKey(pem);
      const curve = privateKey.asymmetricKeyDetails?.namedCurve;
      if (privateKey.asymmetricKeyType !== 'ec' || curve !== 'prime256v1') {
        throw new Error('AUTH_LOCAL_SIGNING_KEY must be an EC P-256 (ES256) private key');
      }
    } else {
      privateKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    }
    const publicKey = createPublicKey(privateKey);
    const publicJwk = await exportJWK(publicKey);
    const kid = await calculateJwkThumbprint(publicJwk);
    return new LocalSigningKeys(
      privateKey,
      publicKey,
      kid,
      { ...publicJwk, kid, alg: 'ES256', use: 'sig' },
      !pem,
    );
  }
}
