import { readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import type { AppConfig } from '../../config/app-config.js';

/**
 * Builds the pg driver adapter.
 *
 * Cost/scalability: no RDS Proxy (it would keep Aurora from auto-pausing, section 9). Each
 * Lambda execution holds at most `dbPoolMax` (default 1) connections and closes idle ones
 * quickly, so an idle API lets the cluster pause; reserved concurrency x pool size caps the
 * total connections Aurora must serve (section 8).
 *
 * Security: in AWS, TLS with full certificate + hostname verification against the RDS CA
 * bundle (SEC-06). Node's TLS checks the hostname whenever rejectUnauthorized is true.
 */
export const createPgAdapter = (config: AppConfig): PrismaPg => {
  const ssl =
    config.dbSslMode === 'verify-full'
      ? {
          rejectUnauthorized: true,
          ...(config.dbSslCaPath ? { ca: readFileSync(config.dbSslCaPath, 'utf8') } : {}),
        }
      : false;

  return new PrismaPg({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    connectionTimeoutMillis: config.dbConnectTimeoutMs,
    // Release idle connections fast so a quiet API does not keep the DB awake.
    idleTimeoutMillis: 10_000,
    // Bound any single statement; the API's own p95 targets are far below this.
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 15_000,
    application_name: 'bagcheck-api',
    ssl,
  });
};
