/**
 * Integration test database (spec section 13): real PostgreSQL 16, real migrations, real RLS.
 *
 * - Default: starts postgres:16-alpine with Testcontainers (needs Docker; CI has it).
 * - Or set TEST_ADMIN_DATABASE_URL to a superuser URL of any disposable PostgreSQL 16
 *   (e.g. `docker compose up -d` then postgresql://postgres:postgres@localhost:5432/postgres).
 *   A fresh database named bagcheck_it_<timestamp> is created there and dropped afterwards.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { bootstrapDatabase, ROLES } from '../../scripts/db-bootstrap.js';

export interface DbUrls {
  admin: string;
  migrator: string;
  api: string;
  readonly: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    db: DbUrls;
  }
}

const PASSWORDS = {
  migrator: 'it_migrator_pw_123',
  api: 'it_api_pw_123456',
  readonly: 'it_readonly_pw_12',
};

const roleUrl = (adminUrl: string, dbName: string, user: string, password: string): string => {
  const u = new URL(adminUrl);
  u.username = user;
  u.password = password;
  u.pathname = `/${dbName}`;
  u.search = '';
  return u.toString();
};

export default async function setup(project: TestProject) {
  let container: StartedPostgreSqlContainer | undefined;
  let adminUrl = process.env.TEST_ADMIN_DATABASE_URL;
  if (!adminUrl) {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    adminUrl = container.getConnectionUri();
  }

  const dbName = `bagcheck_it_${Date.now()}`;
  await bootstrapDatabase({ adminUrl, dbName, passwords: PASSWORDS, allowMigratorCreateDb: false });

  const urls: DbUrls = {
    admin: roleUrl(
      adminUrl,
      dbName,
      new URL(adminUrl).username,
      decodeURIComponent(new URL(adminUrl).password),
    ),
    migrator: roleUrl(adminUrl, dbName, ROLES.migrator, PASSWORDS.migrator),
    api: roleUrl(adminUrl, dbName, ROLES.api, PASSWORDS.api),
    readonly: roleUrl(adminUrl, dbName, ROLES.readonly, PASSWORDS.readonly),
  };

  // Apply the real migrations as the real owner role, exactly as CI/CD will.
  const require = createRequire(import.meta.url);
  const prismaCli = join(dirname(require.resolve('prisma/package.json')), 'build', 'index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: join(import.meta.dirname, '..', '..'),
    env: { ...process.env, MIGRATOR_DATABASE_URL: urls.migrator },
    stdio: 'inherit',
  });

  project.provide('db', urls);

  return async () => {
    if (container) {
      await container.stop();
      return;
    }
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  };
}
