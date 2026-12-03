# Progress

## M0 — Repo scaffold (BC-09, BC-58, BC-70) — done (CI green, PR #3)

- pnpm monorepo: `apps/web`, `apps/api`, `packages/contracts`, `packages/config`.
- Shared ESLint (strict type-checked, `no-explicit-any` = error), TS and Prettier presets.
- `docker-compose.yml`: PostgreSQL 16, bound to 127.0.0.1 (S3 moved to AWS Emulator, ADR-011).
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

## M3 — Core API (BC-15, BC-16, BC-18, BC-20, BC-23, BC-64) — done (CI green, PR #5)

Decision: [ADR-011](adr/011-local-s3-aws-emulator.md) (local S3 = AWS Emulator; LocalStack needs a
paid licence for company use).

| M3 acceptance item              | Where                                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lot lookup                      | `GET /records/{lotNo}`: current version, photos in order, presigned GET URLs (10 min)                                                                            |
| Presign                         | `POST /records/{lotNo}/photos:presign`: claims a new Lot for the Area, 30/min/user rate limit, PUT URL (5 min) signing Content-Type + SHA-256 (+ SSE-KMS in AWS) |
| Confirm                         | `POST .../photos/{photoId}:confirm`: HeadObject size/type/SHA-256 + JPEG/WebP magic bytes                                                                        |
| Save version, 409, idempotency  | `POST .../versions`: section 4 transaction (FOR UPDATE, rules, confirmed photos, append), 409 with who/when, `Idempotency-Key` (24 h, advisory lock)             |
| Area rules                      | min/max photos, reason on update, rules version recorded                                                                                                         |
| problem+json errors             | stable codes from `@bagcheck/contracts`                                                                                                                          |
| OpenAPI committed + drift check | `docs/openapi.json`; `openapi.test.ts` fails on drift; `pnpm openapi:update`                                                                                     |
| Spec test 1                     | `records.int.test.ts` (new Lot, 5 photos → v1, supervisor sees it)                                                                                               |
| Spec test 2                     | `records.int.test.ts` (concurrent saves → one 201 + one 409; also two first saves)                                                                               |
| Spec test 7                     | `records.int.test.ts` (RULE_MIN_PHOTOS, REASON_REQUIRED, RULE_MAX_PHOTOS)                                                                                        |
| Spec test 8                     | `s3-emulator.int.test.ts` (real presigned PUT: wrong SHA-256 → 400, wrong type → 403) + `records.int.test.ts` (CHECKSUM_MISMATCH, non-image refused)             |
| Spec test 11                    | `records.int.test.ts` (retry → one version; concurrent retries; key reuse refused)                                                                               |
| Tests 3/4 on real endpoints     | `records.int.test.ts`                                                                                                                                            |

- **Verified in CI 2026-12-03:** AWS Emulator started on the runner; 74 integration tests passed,
  including the 5 real-S3 tests in `s3-emulator.int.test.ts`. Also verified locally (Docker Desktop):
  74 integration tests on PostgreSQL 16 + AWS
  Emulator, 103 API unit tests, OpenAPI drift test.
- Bugs caught by the new tests before CI: `pg_advisory_xact_lock` returns `void`, which Prisma
  cannot read (idempotency returned 500); Vitest picked the AWS SDK's bundler-only build.

## Next: M4 — Operator app (BC-19, BC-21, BC-22, BC-24, BC-25, BC-71)

Area picker, scan + manual entry, camera, compress + upload with progress/retry, draft summary,
409 UX, success screen; Playwright happy path. Local browser uploads to the emulator go through
the Vite proxy (ADR-011 q5).
