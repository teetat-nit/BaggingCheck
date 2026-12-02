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
  };

  if (nodeEnv === 'production' && config.logLevel === 'debug') {
    problems.push('LOG_LEVEL=debug is not allowed in production (section 9: no debug logs)');
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
};
