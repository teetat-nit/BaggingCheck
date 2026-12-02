/**
 * Creates a local (username + password) account until the Admin screens exist (M5).
 *
 *   pnpm --filter @bagcheck/api user:create -- --username emp10234 --name "Somchai P." \
 *     --role Operator [--role AreaAdmin] [--area SB:operator] [--email a@b.c]
 *
 * A random one-time password is printed ONCE; the user must change it at first sign-in.
 * Runs as the schema owner (MIGRATOR_DATABASE_URL), e.g. from a bastion/CodeBuild job in AWS.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { isAppRole, normalizeUsername, USERNAME_PATTERN } from '@bagcheck/contracts';
import { PasswordHasher } from '../src/auth/local/password-hasher.js';
import { type AreaRole, PrismaClient } from '../src/generated/prisma/client.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const AREA_ROLES: readonly AreaRole[] = ['operator', 'supervisor', 'area_admin'];

const { values } = parseArgs({
  // pnpm may forward a literal "--"; drop it so the options after it are still parsed.
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    username: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    role: { type: 'string', multiple: true, default: [] },
    area: { type: 'string', multiple: true, default: [] },
  },
});

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

const username = normalizeUsername(values.username ?? '');
if (!USERNAME_PATTERN.test(username)) fail(`--username must match ${USERNAME_PATTERN.source}`);
const displayName = values.name?.trim() || fail('--name is required');
const roles = values.role.map((r) => (isAppRole(r) ? r : fail(`unknown --role ${r}`)));
const areas = values.area.map((spec) => {
  const [code, role] = spec.split(':');
  if (!code || !role || !(AREA_ROLES as readonly string[]).includes(role)) {
    return fail(`--area must look like SB:operator (roles: ${AREA_ROLES.join(', ')})`);
  }
  return { code: code.toUpperCase(), role: role as AreaRole };
});

const url = process.env.MIGRATOR_DATABASE_URL ?? fail('MIGRATOR_DATABASE_URL is required');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 1 }) });

try {
  const oneTimePassword = randomBytes(12).toString('base64url'); // 16 chars, ~96 bits
  const passwordHash = await new PasswordHasher().hash(oneTimePassword);

  await prisma.$transaction(async (tx) => {
    const user = await tx.appUser.create({
      data: {
        displayName,
        email: values.email ?? null,
        localCredential: { create: { username, passwordHash, mustChangePassword: true } },
        appRoles: { create: roles.map((role) => ({ role })) },
      },
    });
    for (const a of areas) {
      const area = await tx.area.findUnique({ where: { code: a.code } });
      if (!area) throw new Error(`Area ${a.code} not found`);
      await tx.userArea.create({ data: { userId: user.id, areaId: area.id, role: a.role } });
    }
  });

  console.log(`Created local user "${username}".`);
  console.log(
    `One-time password (shown once, must be changed at first sign-in): ${oneTimePassword}`,
  );
} finally {
  await prisma.$disconnect();
}
