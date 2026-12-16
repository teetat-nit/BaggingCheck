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

## M4 — Operator app (BC-19, BC-21, BC-22, BC-24, BC-25, BC-71) — done (CI green, PR #6)

Decision: [ADR-012](adr/012-operator-app-delivery.md) (API types from `@bagcheck/contracts`; E2E
in PR CI on the local stack until Dev exists; dev uploads through the Vite proxy; sign-in stays
local per ADR-009).

| M4 acceptance item        | Where                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Login                     | Local sign-in (ADR-009); MSAL client plugs in later as a `RedirectAuthClient` once Entra (D7) is ready                         |
| Area picker               | `area/useWorkArea.ts` + `AreaPicker`: Operator Areas from `GET /areas`, auto-pick when one, remembered per user (localStorage) |
| Scan + manual entry       | `scan/Scanner.tsx` (ZXing QR + PDF417, 10 fps, vibrate + beep, lazy chunk); manual field with the shared Lot No. rule          |
| Camera                    | `photos/CameraSheet.tsx`: rear camera via getUserMedia, stream released on close; phone-camera fallback                        |
| Compress + upload         | 1600 px / JPEG 0.8 (EXIF dropped, capture time kept), SHA-256 in a Web Worker, presign → PUT (XHR progress) → confirm          |
| Progress / retry / cancel | 3 parallel uploads, 3 tries with backoff, re-presign on expiry, per-photo retry and cancel                                     |
| Draft summary             | `lot/draft.ts`: added / removed / total vs Area min–max, reason on update; Save disabled when nothing changed or a rule fails  |
| 409 UX                    | "updated by {name} at {time}", Reload keeps the new photos; save retries reuse the `Idempotency-Key`                           |
| Success screen            | `/saved/:lotNo/:version`: Scan next Lot, my recent saves (new `GET /me/recent` + index migration)                              |
| Playwright happy path     | `e2e/tests/operator.spec.ts`; CI job `e2e`                                                                                     |
| No photo caching (PDPA)   | memory only, object URLs revoked on leave; E2E asserts no photo/API entries in Cache Storage                                   |

- **Screens follow the clickable prototype** (`docs/BagCheck MVP v1 – Prototype.html`, walkthrough
  of 2026-12-03): top-bar Area chip, Area picker with minimum photos, Home "บันทึกรูปประกอบ Lot",
  orange block screen for a Lot of another Area, Lot card + banners, photo grid with "ใหม่" tags,
  Save label "บันทึก vN / ต้องมีอย่างน้อย N รูป / ยังไม่มีการเปลี่ยนแปลง", in-app camera only (one
  shot, overlay with Lot / Area / time / photographer), Saved vN screen. Added beyond the
  prototype (it does not draw them): reason field, upload progress/retry, 409 message.
- Found by the Playwright run at phone width: the top bar made pages 574 px wide on a 412 px
  screen (camera shutter unreachable). Fixed; E2E now fails if any screen scrolls sideways.
- **Verified in CI 2026-12-04:** `e2e` job green (Playwright on API + PostgreSQL 16 + AWS Emulator
  on the runner), `quality` and `analyze` green.
- Verified locally 2026-12-04 (Docker Desktop): Playwright happy path green on API + PostgreSQL 16
  - AWS Emulator (browser PUT through the Vite proxy, SigV4 + SHA-256 checked by the emulator);
    76 integration tests, 104 API unit tests, 47 web tests (88% lines); initial JS 121.7 KB gzip
    (ZXing is a 125 KB lazy chunk).
- Still to do by hand before UAT: camera and scanner on real phones (iOS 16+ Safari, Android 10+
  Chrome; spike BC-03), which needs HTTPS (Dev, M6). Lot No. pattern is still the placeholder (D1).

## Local full stack in Docker (dev tooling, between M4 and M5)

- `pnpm stack:up` (`tools/stack.mjs`, `docker-compose.yml` profile `full`, root `Dockerfile`):
  one build + one run for PostgreSQL, AWS Emulator, DB + bucket setup, API and web. The API, web
  and setup share the emulator's network namespace, so `https://127.0.0.1:9297`, its TLS
  certificate and the localhost-only endpoint checks work unchanged. Ports 127.0.0.1 only;
  emulator port not published; telemetry off; no secrets beyond the local-only `.env.example`
  values. Default `docker compose up -d` (CI, `pnpm dev`) still starts PostgreSQL only.
- Verified locally 2026-12-03 (Docker Desktop, behind Zscaler): all 5 services healthy, Playwright
  happy path green against it (`E2E_BASE_URL=http://localhost:5173`), and again after
  `stack:down` + `stack:up`.

## AWS POC inside the Happy Path setup (between M4 and M5)

Decision: [ADR-013](adr/013-poc-on-happy-path-account.md). Plan:
[poc-aws-deploy-backlog.md](backlog/poc-aws-deploy-backlog.md).

- Stack `Bagcheck-Poc` (`infra/`, CDK, own bootstrap qualifier `bcpoc`) in the current account,
  ap-southeast-2: API (also serving the web app and the SEC-09 headers) on Fargate on the Happy
  Path cluster, behind an API Gateway HTTP API (HTTPS) → Happy Path load balancer (listener rule
  on a secret routing header); RDS for PostgreSQL 16.16 db.t4g.micro in two isolated subnets;
  private KMS-encrypted photo bucket; generated secrets. Happy Path stacks are not modified.
- `pnpm poc:deploy` builds, deploys, runs the setup task (bootstrap, migrate, synthetic seed) and
  smoke-tests; it prints the URL. `pnpm poc:destroy` removes it (ask first).
- Found on the way: CloudFront needs account verification; Aurora needs a paid-plan account;
  a `!` rule in `.dockerignore` made CDK hash every `node_modules` file (deploy looked hung);
  Prisma migrate reads only the first certificate of its CA file (now given the one RDS root);
  `db:bootstrap` could not re-run without a real superuser (now checks the flags instead).
- **Verified on AWS 2026-12-04:** setup task green (migrations over verify-full TLS), smoke test
  green (`/api/v1/health`, `/`, `/lot/SB-2026-0001`), protected routes 401 without sign-in, load
  balancer returns 404 without the routing header, CSP / HSTS / frame headers present.
- Still to do by hand: sign in and run the operator flow on real phones (camera, scanner, photo
  upload to S3); Playwright E2E against the POC URL.
- **Office hours (2026-12-09):** EventBridge Scheduler starts the database at 08:00 and the API at
  08:10, Monday to Friday, and stops the API at 17:00 and the database at 17:05 every day
  (Asia/Bangkok; `infra/lib/office-hours.ts`, `officeHours` in `infra/cdk.json`). Manual override:
  `pnpm poc:start` / `poc:stop` / `poc:status`; `poc:deploy` starts a stopped POC first. The DB
  backup window moved to 12:00 Thailand time. Verified on AWS: one-time copies of the deployed
  schedules (same roles and input) stopped and started the API and database.

## M5 — Report and Admin (BC-27, BC-28, BC-29, BC-31, BC-61, BC-66, BC-67) — done (CI green, PR #9)

Decision: [ADR-014](adr/014-report-and-area-admin.md) (any Area admin may create an Area and
administers it; only operator / supervisor are assignable; delete only an unused Area; zip built
by the API under `exports/` with a 1-day lifecycle and a presigned link; `GET /admin/users`).

| M5 acceptance item | Where                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Search by Lot      | `/report` (shared Lot No. rule); Supervisor sees own Areas, QA / CS all; orange notice for another Area, not-found message    |
| Gallery            | `/report/:lotNo`: photo grid, full-screen viewer (previous / next, keys); photo URLs refreshed before they expire             |
| History            | `GET /records/{lotNo}/versions`: newest first, +added / −removed, reason, who and when                                        |
| Version picker     | tap a history row; `GET /records/{lotNo}/versions/{n}`                                                                        |
| Zip                | `POST /records/{lotNo}/export` (optional `versionNo`): stored zip + `manifest.csv` in `exports/`, presigned download          |
| Area CRUD + rules  | `/admin`: list, create, edit (only changed fields sent), retire, delete when unused; code locked once used, with Lot count    |
| User assignment    | `/admin/areas/:id/users`: assign / remove operator or supervisor; Area admins shown but not removable                         |
| Audit view         | `/admin/areas/:id/audit`: Area and role changes, field old → new, actor, whose role                                           |
| Tests              | API unit + `report-admin.int.test.ts` (18, incl. spec tests 3 and 9); web `report-admin.test.tsx`; E2E `report-admin.spec.ts` |

- New error codes `AREA_CODE_TAKEN`, `AREA_CODE_LOCKED`, `AREA_IN_USE` (409). New migration
  `20261205000000_report_admin` (`GRANT DELETE ON area`); the invariants test now expects the
  trigger's refusal for the API role too.
- Report and Admin are lazy chunks (2.8 KB and 3.8 KB gzip); initial JS 124.7 KB gzip.
- POC: the task role may also read and write `exports/*`; the bucket expires `exports/` after 1 day.
- **Deployed to the POC 2026-12-04:** migration `20261205000000_report_admin` applied by the setup
  task, smoke test green; `/report` and `/admin` pages load, and every new API route answers 401
  without sign-in.
- **Checked by hand on the POC 2026-12-15 (phone):** `sb.supervisor`: search, gallery, history,
  version picker, zip download (photos + `manifest.csv`), other-Area notice. `sb.areaadmin`: create
  an Area, edit its rules, assign and remove a user, audit view, delete the unused Area. All OK.

## Load test suite (BC-35, ahead of M7)

- k6 suite in `loadtest/` (guide: [load-testing.md](load-testing.md)), run from the pinned
  `grafana/k6` image by `tools/loadtest.mjs` (`pnpm loadtest <test>`). Workload levels poc,
  pilot, rollout (SPEC target), factory (P4) and future (P5) live in `loadtest/workloads.json`;
  `--scale` and env overrides cover growth beyond them. Tests: smoke, load, stress, spike, soak,
  breakpoint. Thresholds are the SPEC section 8 p95 targets.
- `pnpm loadtest:seed` (`apps/api/prisma/seed-loadtest.ts`): `lt.*` users per role spread over
  the Areas, extra Areas `LT05`+ for larger levels, and bulk-preloaded Lots (`P{AREA}-…`) for
  the 1M-record report target. POC: `node tools/poc-deploy.mjs seed-loadtest` (one-off ECS task;
  needs a `poc:deploy` first so the image has the script).
- **Verified locally 2026-12-14** (`pnpm stack:up`, workload poc): smoke, 1-minute load and
  spike all PASS, with 0% failed requests. The run covered photos really uploaded to S3 (AWS
  Emulator), the 409 race and the export. Found on the way: preloaded photos dated "now" counted
  against the presign limit of 30 per user per minute, so they now take their Lot's date.
- **Run on the POC 2026-12-16** (workload poc, k6 on a PC in Bangkok through Zscaler, POC in
  Sydney): new image deployed (the first ECR push timed out; the retry passed), `seed-loadtest`
  created 14 users and 4,000 Lots. Smoke: all journeys work, 0% failed. Load (10 min at POC
  peak, 629 requests, up to 16 VUs): 0.16% failed (1 lookup that never reached the API), 99.8%
  checks. k6 marked lookup (327 ms), presign (351 ms) and recent (304 ms) over target, but the
  API's own logs (`latencyMs`) show p95 lookup 20 ms, presign 81 ms, confirm 144 ms, save 55 ms,
  recent 65 ms, reports 8–12 ms, login 808 ms: the gap is 150–300 ms of network from Bangkok to
  Sydney. Peak use: API CPU 11%, memory 12%, DB CPU 10%, 3 DB connections; no 5xx.
- Lesson: SPEC p95 targets must be measured from inside the Region (the M7 run in Test), or
  read from the API logs. A k6 run from the office only checks that the journeys work.
- POC data reset afterwards with the new `node tools/poc-deploy.mjs reset-db --yes`: drops the
  database (append-only triggers stay on), then bootstrap, migrations and the demo seed.
- Still to do: the rollout sign-off in Test with 1M records, k6 run inside the Region (M7).

## Cloud budget proposal

- [budget-proposal.md](budget-proposal.md) (for approval by the C-IT manager, Finance and GC IT):
  USD 300 a month across all environments (Prod 200, Dev 50, Test 50), USD 3,600 for year 1;
  expected year-1 spend USD 1,500–2,300. AWS Budgets per environment with alerts at 50 / 80 /
  100% and forecast, Cost Anomaly Detection, change rules and a setup checklist.

## S3 photo bucket hardening (SEC-04, PDPA)

- `infra/lib/private-bucket.ts` `hardenPrivateBucket()` (reused in M6): bucket-policy denies so
  that only the API's role reads or writes object data (admins, other workloads and anonymous
  callers are refused whatever IAM grants; presigned URLs act as the API role), and every write
  must use SSE-KMS with the app key. On the bucket: TLS 1.2 minimum, ACLs disabled (bucket owner
  enforced), CORS limited to the headers a presigned upload signs.
- **Deployed to the POC 2026-12-16.** End to end as the synthetic demo users: presign, PUT, confirm,
  save, view (bytes match), zip export and download all pass; an operator export is still 403 (API
  role check); CORS refuses an unsigned header. Direct access with the account admin role:
  GetObject, HeadObject and PutObject (with or without the app key) are refused by the bucket
  policy; an unsigned GET is 403; the policy status is not public. Listing object names stays
  possible for admins (keys hold Lot No. and a UUID, no personal data).
- **Account-level S3 Block Public Access turned on 2026-12-16** (all four settings) on the shared
  POC account, after checking that its 3 buckets were already private with no website hosting.
  The POC still serves photos on presigned URLs afterwards.
- For Prod (M6): the same account setting in each BagCheck account, CloudTrail data events on the
  photo bucket, sign the exact file size into the upload URL, decide on S3 Object Lock for evidence.
