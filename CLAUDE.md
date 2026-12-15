# BagCheck — agent guide

**Source of truth:** [docs/SPEC.md](docs/SPEC.md). Read it first. Decisions that amend it are in
[docs/adr/](docs/adr/) (ADR-007 changes the stack versions and API test runner).
Progress and open items: [docs/progress.md](docs/progress.md).

## Rules (from SPEC section 0, short form)

- Work milestone by milestone (SPEC section 14). Don't start the next one until the current one
  passes its acceptance criteria with CI green.
- TypeScript strict; no `any` without a justifying comment.
- Never hard-code secrets, account IDs, Regions or ARNs.
- Never weaken a security control to make a test pass: stop and ask.
- Every endpoint: DTO + validation, `@Roles(...)`, OpenAPI entry, at least one test.
- DB changes only through Prisma migrations. Triggers, RLS, grants and CHECKs go in
  hand-written SQL migrations, and every new table needs explicit GRANTs (ADR-008).
- Auth is deny-by-default: every route needs `@Public()`, `@Authenticated()` or `@Roles(...)`
  (a unit test enforces it). Business code uses `@CurrentPrincipal()` only, never a provider's
  token directly, so sign-in methods stay pluggable (ADR-009: local now, Entra ID later).
- Any route touching a Lot or Area data adds `@AreaScope({ need, lotNo?, areaId? })` (ADR-010):
  the Area always comes from the DB, never from the client or token.
- Trade-offs follow ADR-000: Cost > Scalability > Security > Performance, with SPEC section 7
  as a non-negotiable floor.
- Ask before deploying to Test/Prod, `cdk destroy`, changing key data rules, adding paid
  services, or changing IAM trust / KMS policies / network exposure.

## Commands

```sh
pnpm install
docker compose up -d && cp apps/api/.env.example apps/api/.env && pnpm db:setup
pnpm emulator:up && source ~/.aws/emulator/9297.env && pnpm s3:setup   # local S3 (ADR-011)
pnpm dev                 # contracts watch + API :3000 + web :5173
pnpm stack:up            # OR everything in Docker, one build + one run (stack:down to stop)
pnpm lint && pnpm format:check && pnpm typecheck
pnpm test                # unit tests + coverage gates (no DB)
pnpm test:integration    # PostgreSQL 16 (Testcontainers) + S3 on AWS Emulator (needs Docker)
pnpm test:e2e            # Playwright happy path on the local stack (ADR-012)
pnpm openapi:update      # after an API change: regenerate docs/openapi.json (CI checks drift)
pnpm build               # includes the web 250 KB gzip budget check
pnpm poc:diff / poc:deploy / poc:destroy   # AWS POC on the Happy Path setup (ADR-013); ask first
pnpm loadtest:seed && pnpm loadtest smoke  # k6 load test (docs/load-testing.md); non-local: ask first
```

## Layout

- `apps/api` — NestJS 12 (ESM). `src/common/prisma/prisma.service.ts` `withRls()` is the only
  way business code should run queries (sets `app.user_id` / `app.all_areas`).
- `apps/api/prisma` — schema, migrations (`*_security_rls` holds RLS/triggers/grants), seed.
- `apps/api/src/auth` — guards, decorators, token verifiers (`local/`, `oidc/`), `IdentityService`.
- `apps/api/src/areas` — `GET /areas`, `AreaGuard` + `@AreaScope`, pure rule `decideAreaAccess`.
- `apps/web` — React 19 PWA. No API or photo caching, ever (PDPA). Sign-in clients in
  `src/auth/` (`AuthClient` interface; access token in memory only). Operator flow: `src/pages/`
  (Home, Lot, Saved), `src/lot/` (draft rules), `src/photos/` (compress, SHA-256 worker,
  upload with retry), `src/scan/` (lazy ZXing). API types come from `@bagcheck/contracts` (ADR-012).
- `e2e` — Playwright (mobile viewport, fake camera); runs in PR CI on the local stack.
- `apps/api/src/records` — Lot lookup, presign/confirm, save version; `src/storage` — `ObjectStore`
  (S3 or in-memory). Photo bytes never pass through the API.
- `packages/contracts` — error codes, roles, Lot No. rule, photo limits: shared by web + API.
- `packages/config` — ESLint / TS / Prettier presets.
- `loadtest` — k6 suite (BC-35): `workloads.json` levels poc → future, journeys in `bagcheck.js`;
  run by `tools/loadtest.mjs`; users and preloaded Lots from `apps/api/prisma/seed-loadtest.ts`.
- `infra` — AWS CDK app. POC stack `Bagcheck-Poc` (ADR-013) on the Happy Path VPC, cluster and load
  balancer; deployed by `tools/poc-deploy.mjs`. Never modify the Happy Path stacks.
