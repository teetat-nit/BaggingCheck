/**
 * Typed, validated runtime configuration. Values come from the environment (locally from
 * .env, on Lambda from function config set by CDK + Secrets Manager in M6). Nothing here is
 * hard-coded per environment (spec ground rule 3). Invalid config fails fast at startup.
 */
export type DbSslMode = 'disable' | 'verify-full';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  logLevel: LogLevel;
  corsAllowedOrigins: string[];
  databaseUrl: string;
  dbPoolMax: number;
  dbConnectTimeoutMs: number;
  dbSslMode: DbSslMode;
  dbSslCaPath: string | undefined;
  healthDbCheck: boolean;
  /** Built web app to serve from the API (POC without a CDN, ADR-013). Unset = API only. */
  webDistDir?: string | undefined;
  auth: AuthConfig;
  storage: StorageConfig;
}

/** Photo bucket (spec section 4, SEC-04/05). Region comes from AWS_REGION (never hard-coded). */
export interface StorageConfig {
  photoBucket: string;
  /** undefined = SDK default chain (AWS_REGION on Lambda). */
  region: string | undefined;
  /** Path-style addressing: needed for local emulators on 127.0.0.1. */
  forcePathStyle: boolean;
  /** App CMK for SSE-KMS. Required in production; unset locally (emulator has no KMS key). */
  sseKmsKeyId: string | undefined;
}

/** BagCheck's own username/password login (ADR-009). */
export interface LocalAuthConfig {
  issuer: string;
  audience: string;
  accessTokenTtlSeconds: number;
  /** Absolute session length: one shift by default. */
  sessionMaxHours: number;
  /** Refresh fails after this long without use. */
  sessionIdleMinutes: number;
  /** ES256 private key, PKCS#8 PEM. Required in production; ephemeral in dev/test if unset. */
  signingKeyPem: string | undefined;
  lockoutThreshold: number;
  lockoutMinutes: number;
}

/**
 * An external OpenID Connect provider whose access tokens the API accepts directly
 * (e.g. id `entra` = Microsoft Entra ID / Office 365). Configured only, no code per IdP.
 */
export interface OidcProviderConfig {
  id: string;
  issuer: string;
  audience: string;
  /**
   * Signing keys URL, set explicitly (no runtime discovery call). For Entra ID:
   * https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys
   */
  jwksUri: string;
  subjectClaim: string;
  rolesClaim: string;
  nameClaim: string;
  emailClaim: string;
  /** Create the app_user on first sign-in (spec section 4: "upserted on first call"). */
  jitProvisioning: boolean;
}

export interface AuthConfig {
  local: LocalAuthConfig | null;
  oidc: OidcProviderConfig[];
  /** Secure flag on the refresh cookie. Only `false` for plain-http local dev. */
  cookieSecure: boolean;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid configuration:\n - ${problems.join('\n - ')}`);
    this.name = 'ConfigError';
  }
}

type Env = Record<string, string | undefined>;

const intInRange = (
  env: Env,
  key: string,
  fallback: number,
  min: number,
  max: number,
  problems: string[],
): number => {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${key} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  return n;
};

const oneOf = <T extends string>(
  env: Env,
  key: string,
  allowed: readonly T[],
  fallback: T,
  problems: string[],
): T => {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  problems.push(`${key} must be one of: ${allowed.join(', ')}`);
  return fallback;
};

const parseOrigins = (raw: string | undefined, problems: string[]): string[] => {
  const origins = (raw ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length === 0) problems.push('CORS_ALLOWED_ORIGINS must list at least one origin');
  for (const o of origins) {
    // SEC-10: exact origins only. Never a wildcard, never a path.
    if (o.includes('*')) {
      problems.push('CORS_ALLOWED_ORIGINS must not contain a wildcard (SEC-10)');
      continue;
    }
    try {
      const u = new URL(o);
      if (u.origin !== o)
        problems.push(`CORS origin "${o}" must be a bare origin like https://host`);
    } catch {
      problems.push(`CORS origin "${o}" is not a valid URL`);
    }
  }
  return origins;
};

const PROVIDER_ID = /^[a-z][a-z0-9-]{1,31}$/;

/** Env values may carry PEMs with literal "\n" (single-line secrets): turn them back. */
const pem = (raw: string | undefined): string | undefined =>
  raw ? raw.replace(/\\n/g, '\n').trim() : undefined;

const httpsUrl = (env: Env, key: string, problems: string[], allowHttp: boolean): string => {
  const raw = env[key] ?? '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) {
      problems.push(`${key} must be an https URL`);
    }
    return raw;
  } catch {
    problems.push(`${key} is required and must be a URL`);
    return raw;
  }
};

const loadAuthConfig = (
  env: Env,
  nodeEnv: AppConfig['nodeEnv'],
  problems: string[],
): AuthConfig => {
  const ids = (env.AUTH_PROVIDERS ?? 'local')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (ids.length === 0) problems.push('AUTH_PROVIDERS must list at least one provider');
  if (new Set(ids).size !== ids.length) problems.push('AUTH_PROVIDERS has duplicates');

  const cookieSecure = env.AUTH_COOKIE_SECURE !== 'false';
  if (nodeEnv === 'production' && !cookieSecure) {
    problems.push('AUTH_COOKIE_SECURE=false is not allowed in production');
  }

  let local: LocalAuthConfig | null = null;
  if (ids.includes('local')) {
    const signingKeyPem = pem(env.AUTH_LOCAL_SIGNING_KEY);
    if (nodeEnv === 'production' && !signingKeyPem) {
      problems.push('AUTH_LOCAL_SIGNING_KEY is required in production when local login is on');
    }
    local = {
      issuer: env.AUTH_LOCAL_ISSUER || 'urn:bagcheck:local',
      audience: env.AUTH_LOCAL_AUDIENCE || 'bagcheck-api',
      accessTokenTtlSeconds: intInRange(
        env,
        'AUTH_ACCESS_TOKEN_TTL_SECONDS',
        900,
        60,
        3600,
        problems,
      ),
      sessionMaxHours: intInRange(env, 'AUTH_SESSION_MAX_HOURS', 12, 1, 24, problems),
      sessionIdleMinutes: intInRange(env, 'AUTH_SESSION_IDLE_MINUTES', 240, 5, 1440, problems),
      signingKeyPem,
      lockoutThreshold: intInRange(env, 'AUTH_LOCKOUT_THRESHOLD', 5, 3, 20, problems),
      lockoutMinutes: intInRange(env, 'AUTH_LOCKOUT_MINUTES', 15, 1, 1440, problems),
    };
  }

  const oidc: OidcProviderConfig[] = [];
  for (const id of ids.filter((i) => i !== 'local')) {
    if (!PROVIDER_ID.test(id)) {
      problems.push(`AUTH_PROVIDERS entry "${id}" must match ${PROVIDER_ID.source}`);
      continue;
    }
    const p = `AUTH_OIDC_${id.toUpperCase().replaceAll('-', '_')}_`;
    const issuer = httpsUrl(env, `${p}ISSUER`, problems, nodeEnv !== 'production');
    const audience = env[`${p}AUDIENCE`] ?? '';
    if (!audience) problems.push(`${p}AUDIENCE is required`);
    oidc.push({
      id,
      issuer,
      audience,
      jwksUri: httpsUrl(env, `${p}JWKS_URI`, problems, nodeEnv !== 'production'),
      subjectClaim: env[`${p}SUBJECT_CLAIM`] || 'sub',
      rolesClaim: env[`${p}ROLES_CLAIM`] || 'roles',
      nameClaim: env[`${p}NAME_CLAIM`] || 'name',
      emailClaim: env[`${p}EMAIL_CLAIM`] || 'email',
      jitProvisioning: env[`${p}JIT`] !== 'false',
    });
  }

  return { local, oidc, cookieSecure };
};

const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

const loadStorageConfig = (
  env: Env,
  nodeEnv: AppConfig['nodeEnv'],
  problems: string[],
): StorageConfig => {
  const photoBucket =
    env.S3_PHOTO_BUCKET || (nodeEnv === 'production' ? '' : 'bagcheck-photos-local');
  if (!BUCKET_NAME.test(photoBucket)) problems.push('S3_PHOTO_BUCKET must be a valid bucket name');
  const sseKmsKeyId = env.S3_SSE_KMS_KEY_ID || undefined;
  if (nodeEnv === 'production' && !sseKmsKeyId) {
    problems.push('S3_SSE_KMS_KEY_ID is required in production (SEC-04: SSE-KMS with the app CMK)');
  }
  return {
    photoBucket,
    region: env.AWS_REGION || env.AWS_DEFAULT_REGION || undefined,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    sseKmsKeyId,
  };
};

export const loadConfig = (env: Env = process.env): AppConfig => {
  const problems: string[] = [];
  const nodeEnv = oneOf(
    env,
    'NODE_ENV',
    ['development', 'test', 'production'],
    'development',
    problems,
  );

  const databaseUrl = env.DATABASE_URL ?? '';
  if (!databaseUrl.startsWith('postgresql://') && !databaseUrl.startsWith('postgres://')) {
    problems.push('DATABASE_URL must be a postgresql:// URL');
  }

  const dbSslMode = oneOf(env, 'DB_SSL_MODE', ['disable', 'verify-full'], 'verify-full', problems);
  if (nodeEnv === 'production' && dbSslMode !== 'verify-full') {
    problems.push('DB_SSL_MODE must be verify-full in production (SEC-06)');
  }

  const healthDbCheck = env.HEALTH_DB_CHECK === 'true';

  const config: AppConfig = {
    nodeEnv,
    port: intInRange(env, 'PORT', 3000, 1, 65535, problems),
    logLevel: oneOf(env, 'LOG_LEVEL', ['debug', 'info', 'warn', 'error'], 'info', problems),
    corsAllowedOrigins: parseOrigins(env.CORS_ALLOWED_ORIGINS, problems),
    databaseUrl,
    // Default 1: on Lambda each concurrent execution holds one connection, so reserved
    // concurrency caps total DB connections (section 8).
    dbPoolMax: intInRange(env, 'DB_POOL_MAX', 1, 1, 20, problems),
    // Aurora resume from auto-pause takes ~15 s; 30 s leaves headroom (section 8).
    dbConnectTimeoutMs: intInRange(env, 'DB_CONNECT_TIMEOUT_MS', 30_000, 1_000, 60_000, problems),
    dbSslMode,
    dbSslCaPath: env.DB_SSL_CA_PATH || undefined,
    healthDbCheck,
    webDistDir: env.WEB_DIST_DIR || undefined,
    auth: loadAuthConfig(env, nodeEnv, problems),
    storage: loadStorageConfig(env, nodeEnv, problems),
  };

  if (nodeEnv === 'production' && config.logLevel === 'debug') {
    problems.push('LOG_LEVEL=debug is not allowed in production (section 9: no debug logs)');
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
};
