# Progress

## M0 — Repo scaffold (BC-09, BC-58, BC-70) — code complete, awaiting CI run

- pnpm monorepo: `apps/web`, `apps/api`, `packages/contracts`, `packages/config`.
- Shared ESLint (strict type-checked, `no-explicit-any` = error), TS and Prettier presets.
- `docker-compose.yml`: PostgreSQL 16 + LocalStack S3, bound to 127.0.0.1.
- `pnpm dev` runs contracts (watch) + API (`nest start --watch`) + web (Vite, `/api` proxy).
- API: config validation (rejects CORS `*`, requires TLS verify-full in prod), problem+json
  errors, correlation id, 64 KB body limit, global whitelist ValidationPipe, `/api/v1/health`
  that never touches the DB by default, Swagger at `/api/docs` outside prod.
- Web: Thai-first i18n with English toggle, live Lot No. check using the shared rule, offline
  banner that blocks Next, PWA precaching the shell only, lazy routes. 108 KB gzip initial JS.
- CI: `pr.yml` (lint, format, typecheck, unit + coverage gates, Testcontainers integration
  tests, build incl. bundle budget, `pnpm audit`), `codeql.yml`, Dependabot.

**Demo:** `pnpm install && pnpm test && pnpm build`; `pnpm --filter @bagcheck/api start`
then `curl localhost:3000/api/v1/health` → `{"status":"ok","db":"skipped"}`.

## M1 — Data layer (BC-12, BC-14, BC-60, BC-62) — code complete, DB tests not yet run

- Prisma schema for SPEC section 4 (+ `idempotency_key`), UUID v7 ids.
- Migration `…_init` (generated DDL + `uuid_generate_v7()`).
- Migration `…_security_rls`: CHECKs, append-only + Area + Lot/version triggers, audit
  triggers, pending-photo purge function, column-level grants, RLS policies. See ADR-008.
- `pnpm db:bootstrap` (roles + DB), `pnpm db:migrate`, `pnpm db:seed` (4 Areas, 12 Area users
  and 1 QA/CS user, 20 Lots in every state), `pnpm db:setup` runs all three.
- Integration tests: spec tests **5** (`db-roles.int.test.ts`), **6** (`rls.int.test.ts`),
  **9** (`invariants.int.test.ts`) plus Lot normalisation/uniqueness, fixed Area, version
  counter, same-`expectedVersion` race, rules versioning, audit trail and purge.

**Open item:** the integration suite has not run yet. The dev laptop had no Docker, and a
standalone PostgreSQL was not allowed. It runs in `pr.yml` on the first PR, or locally with
Docker (`pnpm test:integration`) or `TEST_ADMIN_DATABASE_URL=<superuser URL>`.
M1 is not done until that run is green (ground rule 1).

## Next: M2 — Auth and Area access

JWT validation (mock issuer locally), `RolesGuard` + `AreaGuard`, `@Public()` on health,
deny-by-default route test (SEC-02), `/me`, `/areas`, spec tests 3, 4, 10.
