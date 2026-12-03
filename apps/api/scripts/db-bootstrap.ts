/**
 * One-time, per-cluster bootstrap (run before `prisma migrate deploy`):
 *   - creates the three least-privilege login roles (spec section 4)
 *   - creates the application database owned by bagcheck_migrator
 *   - locks down default PUBLIC privileges
 *
 * Idempotent: safe to re-run; it also re-syncs role passwords (e.g. after rotation).
 * Locally it runs against Docker postgres; in AWS (M6) the migration Lambda runs the same
 * function with the cluster master secret and per-role secrets from Secrets Manager.
 */
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

export const ROLES = {
  migrator: 'bagcheck_migrator',
  api: 'bagcheck_api',
  readonly: 'bagcheck_readonly',
} as const;

export interface BootstrapOptions {
  /** Connection URL of a superuser / rds_superuser, pointing at the `postgres` database. */
  adminUrl: string;
  dbName: string;
  passwords: { migrator: string; api: string; readonly: string };
  /** Local dev only: lets `prisma migrate dev` create its shadow database. */
  allowMigratorCreateDb: boolean;
}

const DB_NAME_RE = /^[a-z][a-z0-9_]{2,62}$/;

const withDatabase = (url: string, dbName: string): string => {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  return u.toString();
};

export const bootstrapDatabase = async (opts: BootstrapOptions): Promise<void> => {
  if (!DB_NAME_RE.test(opts.dbName)) throw new Error(`invalid database name: ${opts.dbName}`);
  for (const [k, v] of Object.entries(opts.passwords)) {
    if (v.length < 12) throw new Error(`password for ${k} must be at least 12 characters`);
  }

  const admin = new pg.Client({ connectionString: opts.adminUrl });
  await admin.connect();
  try {
    // On RDS / Aurora the admin is rds_superuser, not superuser.
    const su = await admin.query<{ rolsuper: boolean }>(
      'SELECT rolsuper FROM pg_roles WHERE rolname = current_user',
    );
    const adminIsSuperuser = su.rows[0]?.rolsuper ?? false;

    const roleDefs: [string, string, string][] = [
      [
        ROLES.migrator,
        opts.passwords.migrator,
        opts.allowMigratorCreateDb ? 'CREATEDB' : 'NOCREATEDB',
      ],
      [ROLES.api, opts.passwords.api, 'NOCREATEDB'],
      [ROLES.readonly, opts.passwords.readonly, 'NOCREATEDB'],
    ];
    for (const [role, password, createDb] of roleDefs) {
      const existing = await admin.query<{
        rolsuper: boolean;
        rolreplication: boolean;
        rolbypassrls: boolean;
      }>('SELECT rolsuper, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = $1', [role]);
      const current = existing.rows[0];
      // Only a superuser may even name SUPERUSER / REPLICATION / BYPASSRLS in ALTER ROLE. Without
      // one (RDS), check those flags are off instead of re-stating them; never accept them on.
      let privileged = 'NOSUPERUSER NOREPLICATION NOBYPASSRLS ';
      if (current && !adminIsSuperuser) {
        if (current.rolsuper || current.rolreplication || current.rolbypassrls) {
          throw new Error(
            `role ${role} has SUPERUSER, REPLICATION or BYPASSRLS: refusing to go on`,
          );
        }
        privileged = '';
      }
      const verb = current ? 'ALTER' : 'CREATE';
      // Role names are constants; the password is escaped as a literal (DDL cannot bind params).
      await admin.query(
        `${verb} ROLE ${role} WITH LOGIN NOCREATEROLE ${privileged}${createDb} ` +
          `PASSWORD ${admin.escapeLiteral(password)}`,
      );
    }

    // Without superuser, the admin must be able to SET ROLE to the migrator to make it the
    // database owner.
    if (!adminIsSuperuser) await admin.query(`GRANT ${ROLES.migrator} TO current_user`);

    const db = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [opts.dbName]);
    if (!db.rowCount) {
      await admin.query(`CREATE DATABASE ${opts.dbName} OWNER ${ROLES.migrator} ENCODING 'UTF8'`);
    }
    await admin.query(`REVOKE ALL ON DATABASE ${opts.dbName} FROM PUBLIC`);
    await admin.query(
      `GRANT CONNECT ON DATABASE ${opts.dbName} TO ${ROLES.api}, ${ROLES.readonly}`,
    );
  } finally {
    await admin.end();
  }

  const inDb = new pg.Client({ connectionString: withDatabase(opts.adminUrl, opts.dbName) });
  await inDb.connect();
  try {
    await inDb.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await inDb.query(`GRANT USAGE ON SCHEMA public TO ${ROLES.api}, ${ROLES.readonly}`);
  } finally {
    await inDb.end();
  }
};

const requireEnv = (key: string): string => {
  const v = process.env[key];
  if (!v) throw new Error(`${key} is required`);
  return v;
};

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const dbName = new URL(requireEnv('MIGRATOR_DATABASE_URL')).pathname.slice(1);
  await bootstrapDatabase({
    adminUrl: requireEnv('ADMIN_DATABASE_URL'),
    dbName,
    passwords: {
      migrator: requireEnv('DB_MIGRATOR_PASSWORD'),
      api: requireEnv('DB_API_PASSWORD'),
      readonly: requireEnv('DB_READONLY_PASSWORD'),
    },
    allowMigratorCreateDb: process.env.NODE_ENV !== 'production',
  });
  process.stdout.write(`Bootstrapped database "${dbName}" and roles.\n`);
}
