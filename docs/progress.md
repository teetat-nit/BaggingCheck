# Progress

## M0 — Repo scaffold (BC-09, BC-58, BC-70) — done (CI green, PR #3)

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

## M1 — Data layer (BC-12, BC-14, BC-60, BC-62) — done (CI green, PR #3)

- Prisma schema for SPEC section 4 (+ `idempotency_key`), UUID v7 ids.
- Migration `…_init` (generated DDL + `uuid_generate_v7()`).
- Migration `…_security_rls`: CHECKs, append-only + Area + Lot/version triggers, audit
  triggers, pending-photo purge function, column-level grants, RLS policies. See ADR-008.
- `pnpm db:bootstrap` (roles + DB), `pnpm db:migrate`, `pnpm db:seed` (4 Areas, 12 Area users
  and 1 QA/CS user, 20 Lots in every state), `pnpm db:setup` runs all three.
- Integration tests: spec tests **5** (`db-roles.int.test.ts`), **6** (`rls.int.test.ts`),
  **9** (`invariants.int.test.ts`) plus Lot normalisation/uniqueness, fixed Area, version
  counter, same-`expectedVersion` race, rules versioning, audit trail and purge.

**Verified 2026-12-03:** first CI run with Testcontainers PostgreSQL 16 applied all migrations and
passed every integration test (db-roles 15, rls 12, invariants 13). Earlier `pr` runs had failed
because lint ran before `prisma generate`; fixed in PR #3.

## BC-11 (part of M2) — Local sign-in, pluggable identity providers — done (CI green, PR #3)

Decision: [ADR-009](adr/009-local-login-pluggable-identity.md) (amends ADR-006 / SEC-01).

- DB migration `…_auth_local_and_identities`: `local_credential`, `user_identity`,
  `auth_session`, `user_app_role`; `app_user.entra_oid` moved to `user_identity`; column-level
  grants; audit on role grants.
- API: global `AuthGuard` + `RolesGuard` (deny by default), `@Public` / `@Authenticated` /
  `@Roles`, local ES256 tokens, scrypt passwords, lockout, rotating refresh cookie with reuse
  detection, CSRF header, temporary passwords, `GET /me`, `GET /auth/providers`, and a ready
  (off by default) OIDC verifier for Entra ID. SEC-02 route-metadata test.
- Web: `AuthClient` abstraction + `LocalAuthClient`, login and change-password pages, route
  guard, silent refresh on reload and on 401, sign-out. Token in memory only.
- Tools: `user:create` CLI (one-time password), `auth:keygen`, seed logins for every role.
- Tests: API unit 79 (tokens, OIDC, cookies, service, guards, SEC-02), web 15, integration
  `auth.int.test.ts` (login → /me → refresh → logout against PostgreSQL; JIT provisioning).

**Verified:** `auth.int.test.ts` (6 tests) green in CI against PostgreSQL 16.

## M2 — Auth and Area access (BC-11, BC-13, BC-63, BC-65) — done (CI green, PR #4)

Decision: [ADR-010](adr/010-area-access-guard.md).

| M2 acceptance item                                      | Where                                                                               |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| JWT validation                                          | BC-11 (`AuthGuard`, local ES256 + OIDC verifiers)                                   |
| `RolesGuard`                                            | BC-11 (global, deny by default, SEC-02 test)                                        |
| `AreaGuard`                                             | `@AreaScope({ need, lotNo?, areaId? })` → `AreaGuard`; pure rule `decideAreaAccess` |
| `GET /me`                                               | BC-11                                                                               |
| `GET /areas`                                            | `AreasController`: caller's active Areas with rules and roles; QA/CS sees all       |
| Spec test 3 (SB operator, GR Lot → 403 `AREA_MISMATCH`) | `area.guard.test.ts`, `area-access.int.test.ts` (real DB)                           |
| Spec test 4 (tampered `areaId` rejected)                | same two files                                                                      |
| Spec test 10 (wrong `aud` → 401)                        | `auth.guards.test.ts` (NestJS layer); API Gateway part in M6                        |

- Migration `…_area_access`: `app_lot_area(lot_no)`, a SECURITY DEFINER lookup that returns only
  a Lot's Area id, so the API can answer 403 instead of RLS's "not found".
- Area role always comes from `user_area`, never from the token; retired Areas refuse writes
  (`AREA_RETIRED`); refusals log `AreaMismatchBlocked`.
- Tests 3 and 4 run on probe routes now; they are repeated on the real endpoints in M3.
- **Verified 2026-12-03:** CI applied all 4 migrations on PostgreSQL 16 and passed 55 integration
  tests, including the 9 in `area-access.int.test.ts`.

## Next: M3 — Core API (BC-15, BC-16, BC-18, BC-20, BC-23, BC-64)

Lot lookup, presign, confirm, save version with 409 and idempotency, Area rules, OpenAPI
committed with a CI drift check; spec tests 1, 2, 7, 8, 11. Needs a decision on local S3
(LocalStack image now needs an auth token) before photo upload tests.
