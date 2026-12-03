# BagCheck MVP v1 — Technical Build Spec for Claude Code

Dec 2, 2026 · @Teetat

## 0. How to use this spec (read first, agent)

This spec is the single source of truth for building BagCheck MVP v1. It covers a React + TypeScript PWA and a NestJS API on AWS, with Aurora PostgreSQL Serverless v2 and S3. Copy this doc into the repo as `docs/SPEC.md`. Keep a short `CLAUDE.md` at the root that points to it.

**Ground rules for the agent**

1. Work milestone by milestone (section 14). Do not start the next milestone until the current one passes its acceptance criteria and CI is green.
2. TypeScript `strict` everywhere. No `any` unless it is commented and justified.
3. Never hard-code secrets, account IDs, Region names or ARNs. Read them from CDK context, SSM Parameter Store or Secrets Manager.
4. Never weaken a security control to make a test pass. This covers IAM wildcards, public S3, CORS `*` and turned-off auth. Stop and ask instead.
5. Every endpoint has a DTO with validation, an authorization guard, an OpenAPI entry and at least one test.
6. Database changes only through Prisma migrations, never by hand.
7. Small commits with Conventional Commit messages; one PR per backlog item (BC-xx) where possible.
8. When the spec is silent, choose the simplest option that keeps cost low and security intact. Record it in `docs/adr/NNN-title.md`.

**Ask the human before you**

- deploy to the Test or Prod account, or run `cdk destroy` anywhere
- change the data model's key rules (Lot No. unique, append-only versions)
- add a paid AWS service not listed in section 3, or any third-party SaaS
- change IAM trust policies, KMS key policies or network exposure

**Reference documents:** PRD (Thai, Area-based), sprint backlog BC-01…BC-72, the EA review deck and the clickable prototype (Main, Supervisor, Admin screens).

## 1. Product scope — MVP v1

Today, line operators send photos of bagging evidence through LINE. MVP v1 replaces that with an app that stores photos per Lot No., versioned and auditable, separated by production Area. QA/CS can then find a Lot's evidence in seconds.

**Roles (from Entra ID app roles)**

| Role | Can do | Area scope |
| --- | --- | --- |
| Operator | Scan or type a Lot, add or remove photos in a draft, save a new version | Own assigned Areas only |
| Supervisor | Search a Lot, view photos and history, download zip | Own assigned Areas |
| Area admin | Maintain Area master and the Area rules; assign users to Areas | Areas they administer |
| QA / CS | Search and view any Lot, download zip | All Areas, read-only |

**In scope (v1)**

- Pick an Area at sign-in. Areas come from master data, never hard-coded (initial seed: SB Small bag, BB Big bag, GR Grinding, RP Repack).
- Scan a QR or PDF417 code with the phone camera, with manual Lot No. entry as a fallback.
- Take photos in the app, compress them, and upload them straight to S3 with a presigned URL.
- Save as a new immutable version. A concurrent save returns 409.
- Report: search by Lot No. only, see the current version and its gallery, view the revision history, download a zip.
- Admin: Area CRUD (code locked after first use, retire instead of delete), user–Area assignment, per-Area rules (min/max photos, reason required on update).
- Audit log on master data and permissions.

**Out of scope (v1, kept in Backlog):** offline upload queue (BC-50), Teams alerts (BC-51), checklist OK/NG (BC-52), OMS Lot validation (BC-49), Fabric dashboard (BC-48).

**Domain rules (invariants the code must enforce)**

1. `lot_no` is the business key and is globally unique. One Lot belongs to exactly one Area, fixed when the record is first created.
2. Versions are append-only. No UPDATE or DELETE on `version`, `photo` or `version_photo`. Removing a photo means a new version without it.
3. A save carries `expectedVersion`. If the current version differs, return 409 and change nothing.
4. A user may only read or write Lots in Areas they are assigned to; QA/CS read everything.
5. An Area code cannot change after it is used. An Area in use can only be retired, never deleted.
6. A rule change on an Area applies to saves after the change, never retroactively.

## 2. Architecture overview

Serverless, three tiers, one Region (ap-southeast-7). The phone talks to the API only for small JSON calls, and photo bytes go straight between the phone and S3 on short-lived presigned URLs. That keeps Lambda small, fast and cheap as photo volume grows.

&#91;embedded content: BagCheck v1 architecture on AWS · ap-southeast-7\]

The accent line on the left is the photo path. Every other call passes the JWT authorizer, then NestJS guards, then PostgreSQL RLS: three layers check the user's Area.

**Key decisions (ADR summary, full text in `docs/adr/`)**

| ADR | Decision | Why | Rejected alternative |
| --- | --- | --- | --- |
| 001 | Full high-code on AWS (React + NestJS) | One TypeScript language end to end; no per-user licence; full control of security and cost | Power Apps + Azure (licence per user, limited camera/scan control) |
| 002 | Lambda behind HTTP API for the NestJS app | Pay per request; no servers; fits low, shift-based traffic | ECS Fargate (always-on cost) — kept as fallback per BC-72 |
| 003 | Presigned S3 upload/download | Photo bytes skip Lambda (6 MB payload limit, cost, latency) | Upload through the API |
| 004 | Aurora PostgreSQL Serverless v2 with append-only versions + RLS | Strong transactions for 409 and audit; RLS gives Area isolation in the DB; Aurora Serverless v2 bills per use and pauses when idle | Provisioned RDS (pays 24/7 for a low, shift-based load); DynamoDB (harder reporting and Fabric feed) |
| 005 | Lot No. as the business key, one Lot in one Area | Matches the shop floor; makes search a unique-index hit | Composite key with Order No. |
| 006 | Entra ID for identity, Area membership in the app DB | Uses company accounts; Area admins manage access without IT tickets | Cognito user pool (second identity store) |
| 009 | **Amends 006:** local username/password sign-in first; Entra ID (Microsoft 365) added later by configuration as an OIDC provider | Start before the Entra app registration (D7) is ready; not every operator has an M365 licence | Waiting for Entra; Cognito |

## 3. Tech stack and monorepo layout

One pnpm monorepo, TypeScript end to end, Node.js 22 LTS. Pin exact versions in `package.json` and commit the lockfile.

| Layer | Choice | Notes |
| --- | --- | --- |
| Frontend | React 18 + TypeScript, Vite, React Router, TanStack Query | PWA via `vite-plugin-pwa`; UI in Thai first (i18n with `react-i18next`) |
| Auth (client) | `@azure/msal-react` (Entra ID, auth code + PKCE) | Access token sent as Bearer to the API |
| Scanning | `@zxing/browser` (QR + PDF417) | Camera via `getUserMedia`; manual entry fallback |
| Image handling | Canvas resize to max 1600 px long edge, JPEG q=0.8 | Target ≤ 400 KB per photo |
| Backend | NestJS 10 on AWS Lambda via `@codegenie/serverless-express` | Same app runs locally with `nest start`; Fargate fallback decided by spike BC-72 |
| Validation | `class-validator` + `class-transformer`, global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`) | Shared types in `packages/contracts` |
| ORM / migrations | Prisma (client + Migrate) | Raw SQL migration for RLS policies and triggers |
| Database | Amazon Aurora PostgreSQL Serverless v2 (PostgreSQL 16) | Scales 0–4 ACU and auto-pauses when idle; no RDS Proxy; local dev uses postgres:16 in Docker |
| Object storage | Amazon S3 (photos, web assets) | SSE-KMS, Block Public Access |
| Edge | CloudFront + AWS WAF; API Gateway HTTP API with JWT authorizer | Region ap-southeast-7 |
| IaC | AWS CDK v2 (TypeScript) | `cdk-nag` AwsSolutions pack in CI |
| CI/CD | GitHub Actions with OIDC role per environment | No long-lived AWS keys |
| Testing | Jest + Supertest (API), Vitest + Testing Library (web), Playwright (E2E) | Testcontainers for PostgreSQL |
| Observability | Powertools for AWS Lambda (TypeScript): Logger, Metrics, Tracer; CloudWatch; X-Ray | JSON logs with correlation id |

```
bagcheck/
├─ apps/
│  ├─ web/            # React + TS PWA (Vite)
│  └─ api/            # NestJS app + lambda.ts handler
│     └─ prisma/      # schema.prisma + migrations (incl. RLS SQL)
├─ packages/
│  ├─ contracts/      # shared DTO types, enums, error codes, zod/class-validator schemas
│  └─ config/         # eslint, tsconfig, prettier presets
├─ infra/            # AWS CDK app: stacks per section 10
├─ e2e/              # Playwright tests
├─ docs/             # SPEC.md, adr/, runbooks/
├─ docker-compose.yml # postgres (S3: AWS Emulator, tools/aws-emulator, ADR-011)
└─ .github/workflows/
```

**NestJS module layout (apps/api/src):** `auth` (JWT strategy, roles guard, area guard), `areas` (master + rules), `users` (user–Area), `records` (Lot lookup, versions, 409), `photos` (presign upload/view, confirm), `reports` (search, history, zip), `audit`, `health`, `common` (filters, interceptors, Prisma service with RLS session context).

## 4. Data model (PostgreSQL)

Eight core tables carry v1, plus a small idempotency\_key table (section 5). Photos live in S3; the database holds metadata, versions and audit. All ids are UUID v7 (time-ordered). All timestamps are `timestamptz` in UTC.

| Table | Key columns | Constraints and notes |
| --- | --- | --- |
| `area` | `id`, `code` (2–10 chars), `name_th`, `name_en`, `status` (active / retired), `min_photos`, `max_photos`, `reason_required_on_update`, `rules_version`, `created_at`, `updated_at` | `code` unique; a trigger blocks a `code` change once any `evidence_record` references the Area; no DELETE when referenced |
| `app_user` | `id`, `display_name`, `email`, `is_active`, `last_seen_at` | Provider-neutral (ADR-009). Sign-in methods: `local_credential` (username + scrypt hash) and `user_identity` (`provider`, `subject`, e.g. Entra `oid`); global roles in `user_app_role`; refresh sessions in `auth_session`. External users are created on first sign-in |
| `user_area` | `user_id`, `area_id`, `role` (operator / supervisor / area\_admin) | PK (`user_id`, `area_id`, `role`) |
| `evidence_record` | `id`, `lot_no`, `area_id`, `current_version_no`, `created_by`, `created_at` | `lot_no` UNIQUE (normalised: trimmed, upper-case); `area_id` immutable (trigger) |
| `version` | `id`, `record_id`, `version_no`, `photo_count`, `reason`, `area_rules_version`, `created_by`, `created_at` | UNIQUE (`record_id`, `version_no`); append-only |
| `photo` | `id`, `record_id`, `s3_key`, `sha256`, `bytes`, `content_type`, `width`, `height`, `taken_at`, `uploaded_by`, `status` (pending / confirmed) | `s3_key` unique; append-only after confirm |
| `version_photo` | `version_id`, `photo_id`, `position` | PK (`version_id`, `photo_id`); append-only |
| `audit_log` | `id`, `actor_id`, `entity`, `entity_id`, `action`, `before` jsonb, `after` jsonb, `at` | Written by trigger on `area`, `user_area`; insert-only |

**Indexes:** unique on `evidence_record(lot_no)`; `evidence_record(area_id, created_at desc)`; `version(record_id, version_no desc)`; `photo(record_id)`; `audit_log(entity, entity_id, at desc)`.

**Save-version transaction (must be one transaction):**

1. `SELECT … FROM evidence_record WHERE lot_no = $1 FOR UPDATE`; if absent, INSERT it with the caller's chosen Area.
2. If `current_version_no <> expectedVersion` → roll back, return 409 with the current version number.
3. Check the Area rules: photo count between min and max; reason present if required.
4. Check that every photo id is `confirmed`, belongs to this record and is owned by an allowed uploader.
5. INSERT `version` (`version_no = current + 1`) and its `version_photo` rows; UPDATE `evidence_record.current_version_no`.

**Least-privilege DB roles**

- `bagcheck_migrator`: owns the schema; used only by the migration job in CI.
- `bagcheck_api`: SELECT/INSERT on all tables; UPDATE only on `evidence_record.current_version_no`, `area`, `user_area`, `app_user`, `photo.status` (pending → confirmed). No UPDATE or DELETE on `version`, `version_photo` or `audit_log`; no DDL.
- `bagcheck_readonly`: SELECT only, for reporting and the later Fabric pipeline.

**Row-Level Security:** enable RLS on `evidence_record`, `version`, `photo` and `version_photo`. Policies read `current_setting('app.user_id')` and `current_setting('app.all_areas')`. The API sets both with `SET LOCAL` at the start of every transaction, via a Prisma `$transaction` wrapper in `PrismaService`. Policies allow rows whose `area_id` is in the user's `user_area` set, or all rows when `app.all_areas = 'true'` (QA/CS). RLS is defence in depth; the API guards still check the Area first.

**S3 key format:** `photos/{areaCode}/{lotNo}/{photoId}.jpg`. A photo is uploaded once and can be shared by many versions, so the key has no version segment. The version-to-photo mapping lives in `version_photo`.

## 5. API specification

REST over HTTPS, JSON, base path `/api/v1`. The OpenAPI document is generated by `@nestjs/swagger` and committed as `docs/openapi.json`, and CI fails if it drifts. Every route requires a valid Entra ID access token; the only exception is `GET /health`.

| Method + path | Roles | Purpose |
| --- | --- | --- |
| `GET /me` | any | Profile, roles, assigned Areas |
| `GET /areas` | any | Active Areas the caller may use, with their rules |
| `GET /records/{lotNo}` | Operator, Supervisor, QA/CS | Record + current version + photo view URLs; 404 if new; 403 `AREA_MISMATCH` if the Lot belongs to another Area |
| `POST /records/{lotNo}/photos:presign` | Operator | Body: `areaId`, `contentType`, `bytes`, `sha256`. Returns `photoId`, presigned PUT URL (5 min), required headers |
| `POST /records/{lotNo}/photos/{photoId}:confirm` | Operator | API calls HeadObject, checks size, type and checksum, then sets `confirmed` |
| `POST /records/{lotNo}/versions` | Operator | Body: `areaId`, `expectedVersion`, `photoIds[]`, `reason?`. Returns 201 with the new version, or 409 |
| `GET /records/{lotNo}/versions` | Supervisor, QA/CS, Operator (own Area) | History: who, when, added/removed counts |
| `GET /records/{lotNo}/versions/{n}` | same | Photos of one version (presigned GET, 10 min) |
| `POST /records/{lotNo}/export` | Supervisor, QA/CS | Zip of the current version; returns a presigned URL to the zip (synchronous for ≤ 50 photos) |
| `GET /me/recent` | Operator | My last 20 saves |
| `GET/POST/PATCH /admin/areas` | Area admin | Create, edit, retire; code locked after use |
| `GET/PUT/DELETE /admin/areas/{id}/users` | Area admin | Assign or remove users for that Area |
| `GET /admin/audit?entity=&id=` | Area admin | Audit trail |
| `GET /health` | public | Liveness, plus a DB check behind a flag |

**Error format (RFC 9457 problem+json):** `{ type, title, status, code, detail, traceId }`. Stable `code` values live in `packages/contracts`: `VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `AREA_MISMATCH`, `AREA_RETIRED`, `LOT_NOT_FOUND`, `VERSION_CONFLICT`, `RULE_MIN_PHOTOS`, `RULE_MAX_PHOTOS`, `REASON_REQUIRED`, `PHOTO_NOT_CONFIRMED`, `CHECKSUM_MISMATCH`, `RATE_LIMITED`, `INTERNAL`.

**Upload flow (no file bytes pass through Lambda):**

1. The client compresses the photo and computes SHA-256 in a Web Worker.
2. `presign` → the API checks role, Area and rule max; inserts a `photo` row as `pending`; returns a PUT URL signed with `Content-Type`, `x-amz-checksum-sha256` and SSE-KMS headers. Allowed types are JPEG and WebP, up to 2 MB.
3. The client PUTs to S3 directly, with progress and retry (3 tries, exponential backoff).
4. `confirm` → the API runs HeadObject and checks the checksum and size, then sets `confirmed`.
5. `versions` → the transaction in section 4. Pending photos older than 24 h are cleaned up by a daily scheduled Lambda (S3 delete + row delete).

**Lot No. input rule:** trim, upper-case, then match the pattern from BC-01 (placeholder `^[A-Z0-9-]{6,30}$` until confirmed). Validate on both client and API.

**Idempotency:** `POST /versions` accepts an `Idempotency-Key` header (UUID). A retried key returns the first result for 24 h; store it in an `idempotency_key` table.

**Rate limits:** API Gateway default route throttling of 50 rps steady and 100 burst; presign is limited to 30 per user per minute in the app.

## 6. Frontend PWA spec

One React app serves all roles. Routes are gated by role. Screens follow the clickable prototype (Main, Supervisor, Admin), so match its layout and Thai copy.

| Route | Role | Key behaviour |
| --- | --- | --- |
| `/login` | all | MSAL redirect; after login, pick an Area if the user has more than one; remember the choice in `localStorage` |
| `/` (Home) | Operator | Area chip in the top bar (tap to change); big Scan button; manual Lot No. field with live format check |
| `/lot/:lotNo` | Operator | New vs existing Lot banner; current photos; in-app camera; draft add/remove; change summary; Save is disabled when nothing changed or a rule fails |
| `/saved/:lotNo/:version` | Operator | Success screen; "Scan next Lot" action; my recent saves |
| `/report` | Supervisor, QA/CS | Search by Lot No. only; Area badge; warning when the Lot is outside the user's Areas |
| `/report/:lotNo` | Supervisor, QA/CS | Current version header, gallery with full-screen view, history list, version picker, zip download |
| `/admin/areas` | Area admin | Area list, create/edit/retire, code locked after use, rules form |
| `/admin/areas/:id/users` | Area admin | Assign or remove users by role |

**Camera and scanning**

- Use `getUserMedia({ video: { facingMode: 'environment' } })`. Release the stream when the user leaves the screen.
- Decode with ZXing at 10 fps max. Support QR and PDF417. Vibrate and beep on success.
- Supported browsers: Safari on iOS 16+ and Chrome on Android 10+, as verified by spike BC-03.

**Photos**

- Resize to a 1600 px long edge, JPEG quality 0.8, strip EXIF except the capture time. Hash with SHA-256 in a Web Worker.
- Up to 3 uploads in parallel, with per-photo progress, retry and cancel.
- Never write photos to IndexedDB or the Cache API in v1. Hold them in memory only, and clear them after save or when the user leaves (PDPA, BC-32).

**Concurrency UX:** on 409, show "This Lot was updated by {name} at {time}. Reload to see the latest." Reload keeps the user's unsaved new photos in the draft.

**PWA:** web app manifest (Thai name, icons, `display: standalone`). The service worker precaches only the app shell. API calls are network-only, and no API responses or images are cached. Offline shows a clear banner and blocks save; the offline queue is v2 (BC-50).

**State and data:** TanStack Query for server state; keep the access token in MSAL's memory cache, never in `localStorage`; a typed API client generated from `docs/openapi.json` (`openapi-typescript`).

**Accessibility and UX on the line:** touch targets ≥ 44 px; works with gloves (large buttons); readable in bright light; Thai default with English toggle; WCAG 2.1 AA contrast.

**Performance budget:** initial JS ≤ 250 KB gzip; LCP ≤ 2.5 s on 4G; code-split the admin and report routes.

## 7. Security requirements

The baseline is OWASP ASVS Level 1, plus the controls below. Every item is testable: the ID is cited in the PR that implements it and in the security review (BC-32).

| ID | Area | Requirement |
| --- | --- | --- |
| SEC-01 | Identity | Enabled providers only (`AUTH_PROVIDERS`: `local` now, Entra ID later; ADR-009). Every token is verified for signature, `iss`, `aud`, `exp`, `nbf` (NestJS; API Gateway authorizer per ADR-009). Roles come from the token and/or `user_app_role`; Area from `user_area` (never trust a client-sent Area alone). Local accounts: scrypt hashes, lockout, rotating httpOnly refresh cookie |
| SEC-02 | Authorization | Deny by default: a global `RolesGuard` + `AreaGuard`; every controller method declares `@Roles(...)`; a unit test fails if a route lacks it |
| SEC-03 | Data isolation | PostgreSQL RLS by Area (section 4) and DB roles without UPDATE/DELETE on version tables |
| SEC-04 | S3 | Block Public Access on account and bucket; bucket policy denies non-TLS (`aws:SecureTransport`) and requires SSE-KMS with the app's CMK; versioning on; CloudFront reaches the web bucket only via OAC |
| SEC-05 | Presigned URLs | PUT expires in 5 min, GET in 10 min; signed with content-type, checksum and KMS headers; key path built on the server only |
| SEC-06 | Secrets | DB credentials in Secrets Manager with rotation (30 days); Lambda connects directly to the Aurora writer endpoint over TLS (verify-full) with the Secrets Manager credential, cached in memory between invocations; no RDS Proxy; no secrets in env files or logs |
| SEC-07 | Network | Aurora in private isolated subnets; Lambda in private subnets; VPC endpoints for S3 (gateway), Secrets Manager, KMS, CloudWatch Logs; no NAT gateway unless an outbound need is approved |
| SEC-08 | Edge | AWS WAF on CloudFront: AWSManagedRulesCommonRuleSet, KnownBadInputs, AmazonIpReputationList, rate rule of 1,000 requests per 5 min per IP; optional geo-restriction to TH |
| SEC-09 | Headers | CSP (`default-src 'self'`; `img-src` self + bucket domain; `connect-src` API + login.microsoftonline.com), HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy: camera=(self)` via a CloudFront response headers policy |
| SEC-10 | CORS | The API allows only the CloudFront origin of that environment; no wildcard |
| SEC-11 | IAM | One role per Lambda; least privilege (`s3:PutObject` / `GetObject` on `photos/*` only, `kms:GenerateDataKey` / `Decrypt` on the app CMK); `cdk-nag` errors block the merge |
| SEC-12 | CI/CD | GitHub OIDC roles scoped to repo + branch + environment; Prod deploy requires manual approval; dependency scan (`pnpm audit`, Dependabot) and CodeQL on every PR |
| SEC-13 | Audit | CloudTrail (org-level from GC), app `audit_log` for master data and permissions, S3 server access logs or CloudTrail data events on the photo bucket |
| SEC-14 | Privacy (PDPA) | Photos must not show faces; this is covered by the SOP. Logs store user id, not email. No photos cached on the device. Retention per BC-33 enforced by S3 lifecycle |
| SEC-15 | Input | Global ValidationPipe whitelist; max body 64 KB; Lot No. pattern; file type and size enforced at presign and confirm |

**Threats to test explicitly:** IDOR across Areas (Operator in SB reading a GR Lot), tampering with `areaId` in the body, replaying a presigned URL after expiry, uploading a non-image with a `.jpg` name, racing two saves on one Lot, and a token for another app (`aud` mismatch).

## 8. Performance and scalability

The v1 pilot is one line in one Area; the design must reach all four Areas, and more, with configuration only. Sizing assumptions are below and are to be confirmed by the BC-06 baseline.

| Assumption | Pilot | All Areas (design target) |
| --- | --- | --- |
| Lots saved per day | \~100 | \~1,000 |
| Photos per save | 5 | 5 |
| Peak concurrent users | 10 | 100 |
| Records after 3 years | \~100,000 | \~1,000,000 |
| Photo storage per year | \~75 GB | \~0.75 TB (at 400 KB per photo) |

**Service-level targets (p95, measured in Test with BC-35)**

| Operation | Target |
| --- | --- |
| `GET /records/{lotNo}` (warm) | ≤ 300 ms |
| `POST /versions` | ≤ 500 ms |
| Presign | ≤ 200 ms |
| Lambda cold start (NestJS) | ≤ 1.5 s; if it is more, see below |
| First request after the database paused | ≤ 20 s, with a "Connecting…" message |
| Upload of 5 photos on line Wi-Fi | ≤ 15 s total |
| Report search over 1M records | ≤ 500 ms |
| Availability (business hours) | 99.5% |

**How the design scales**

- Stateless API on Lambda scales per request. Reserved concurrency (e.g. 50) and Prisma `connection_limit=1` per Lambda cap the database at about 50 connections. Check `max_connections` for the chosen max ACU in BC-72.
- Photo bytes never touch Lambda (presigned URLs), so API load stays small as photo volume grows.
- Lot lookup is a unique-index hit. Reports query by Lot only, with no free-text search in v1.
- New Areas are data (Area master + `user_area`), not code. S3 prefixes per Area keep lifecycle and access rules separable.
- Aurora Serverless v2 scales compute in 0.5 ACU steps between min and max without downtime. Raise max ACU when `ACUUtilization` stays above 80%. Beyond the pilot, add a reader in a second AZ for faster failover and for the Fabric feed. With a single writer, Aurora recovers a failed writer by itself; 99.5% availability allows that.
- **Auto-pause handling:** the first query after a pause waits while the database resumes (about 15 s). The API sets a 30 s connect timeout and retries once on connection errors (Prisma P1001/P1017). The web shows "Connecting…" instead of an error. In Prod, an EventBridge Scheduler rule calls `POST /internal/warmup` (IAM-auth only) 10 min before each shift starts.

**Cold-start controls (NestJS on Lambda)**

- Bundle with esbuild into one file and tree-shake. Lazy-load the admin and report modules. Cache the Nest app instance across invocations.
- Use arm64 (Graviton) with 1024 MB memory; tune it with AWS Lambda Power Tuning.
- If the p95 cold start is above 1.5 s after this, enable provisioned concurrency of 1–2 during shift hours only (scheduled), or move to ECS Fargate per the BC-72 decision.

**Client performance:** compression on the device cuts upload size by about 80%. Send three parallel PUTs. Retry with backoff. Show the save as done only after the API returns 201.

## 9. Cost guardrails

Cost scales with usage, not with users: there is no per-user licence. The fixed floor is the database plus network endpoints, so those are sized deliberately. Real monthly figures come from AWS Pricing Calculator in BC-55 for ap-southeast-7; this section sets the rules the agent must follow.

| Cost driver | Rule |
| --- | --- |
| Aurora PostgreSQL Serverless v2 (main database cost) | Pay per ACU-hour, not per instance-hour. Aurora Standard storage (not I/O-Optimized) at this low I/O. One writer and no reader in the pilot. Dev/Test: min 0 ACU, max 2 ACU, auto-pause after 5 min idle. Prod: min 0 ACU, max 4 ACU, auto-pause after 60 min idle. No compute charge while paused; storage and backups are still billed |
| RDS Proxy | Not used: a proxy keeps connections open, so the database never pauses |
| Things that keep the DB awake | `/health`, alarms, canaries and dashboards must not open DB connections; no logical replication; the daily cleanup job runs once, inside shift hours |
| VPC endpoints / NAT | No NAT gateway. Interface endpoints only where needed (Secrets Manager, KMS, Logs), in 1 AZ for Dev/Test; S3 gateway endpoint (free) |
| Lambda | arm64; right-size memory with Power Tuning; provisioned concurrency only on a schedule, and only if cold start fails its target |
| S3 photos | Intelligent-Tiering, or lifecycle to Standard-IA at 30 days and Glacier Instant Retrieval at 180 days (final rule per BC-33); abort incomplete multipart uploads after 1 day; clean up pending uploads daily |
| Data transfer | Photos are viewed through short-lived presigned GET URLs (no CloudFront for photos in v1); web assets served from CloudFront with long cache on hashed files |
| CloudWatch | Log retention: 30 days Dev/Test, 90 days Prod (export to S3 if longer is required); no debug logs in Prod; metrics via EMF rather than custom PutMetricData calls |
| WAF | One web ACL per environment with managed rule groups only |
| Environments | Dev and Test can be torn down and redeployed from CDK; Prod uses `RemovalPolicy.RETAIN` on data |

**Controls the agent must add in CDK**

- Tag every resource with `app=bagcheck`, `env`, `owner`, `cost-center` (values from CDK context).
- AWS Budgets per account with alerts at 50%, 80% and 100% of the approved monthly amount. Send them to SNS, then email to the Tech Lead.
- Cost Anomaly Detection monitor on the account.
- A `docs/cost.md` that lists each resource, its size and its Pricing Calculator line. Update it when the infra changes.

## 10. Infrastructure as Code and environments

All infrastructure is AWS CDK v2 in TypeScript under `infra/`. There is one CDK app, and each environment is a stage. Nothing is created in the console, except the GC landing-zone items that GC owns.

| Stack | Contents | Depends on |
| --- | --- | --- |
| `NetworkStack` | VPC (2 AZ), private-isolated subnets for Aurora, private subnets for Lambda, S3 gateway endpoint, interface endpoints (section 9), security groups | — |
| `SecurityStack` | KMS CMK (app data, rotation on), Secrets Manager secret for DB, GitHub OIDC deploy role per env, permission boundary | — |
| `DataStack` | Aurora PostgreSQL Serverless v2 cluster with one writer (encrypted with CMK, min/max ACU and auto-pause per section 9, backups 7 d Dev/Test, 35 d Prod, deletion protection Prod), warm-up schedule (Prod), photo bucket (+ lifecycle, CORS for PUT from web origin only, versioning) | Network, Security |
| `ApiStack` | NestJS Lambda (arm64, esbuild bundle), HTTP API + JWT authorizer (Entra issuer + audience from context), access logs, throttling, migration Lambda, cleanup Lambda + EventBridge schedule | Data |
| `WebStack` | Web bucket (private), CloudFront with OAC, response headers policy (SEC-09), WAF web ACL (must be in us-east-1 for CloudFront: use a cross-region stack or `crossRegionReferences`) | Api |
| `ObservabilityStack` | Dashboard, alarms, SNS topic, budgets, anomaly monitor | all |

**Environments**

| Env | AWS account | Deploy trigger | Data |
| --- | --- | --- | --- |
| local | none (Docker Compose: postgres:16; S3: AWS Emulator, ADR-011) | `pnpm dev` | seed script: 4 Areas, 6 users, 20 Lots |
| dev | bagcheck-dev | push to `main` | seed allowed, can be destroyed |
| test | bagcheck-test | release tag `v*` + manual approval | anonymised copies only; SIT/UAT |
| prod | bagcheck-prod | same tag after Test sign-off + manual approval (CAB, BC-41) | real data; RETAIN on DB and bucket |

**CDK rules:** read env values from `cdk.json` context per stage, never `process.env` at synth; apply `cdk-nag` AwsSolutionsChecks with documented suppressions only; use `RemovalPolicy.RETAIN` for Prod data; run `cdk diff` in the PR comment for every infra change; bootstrap each account with a custom qualifier and the GC permission boundary.

**Database migrations:** a migration Lambda (or CodeBuild step) runs `prisma migrate deploy` as `bagcheck_migrator` before the new API version takes traffic. Migrations must be backward-compatible (expand, then contract) so a rollback of the API is safe.

## 11. CI/CD, quality gates and definition of done

GitHub Actions runs every gate on every PR. A red gate blocks the merge, and there is no manual override in v1.

**Pipelines**

1. `pr.yml` (pull request): install with a frozen lockfile → lint (ESLint, Prettier check) → `tsc --noEmit` for all packages → unit tests with coverage → API integration tests (Testcontainers PostgreSQL) → build web and api → `cdk synth` + `cdk-nag` → OpenAPI drift check → `pnpm audit --audit-level=high` → CodeQL → post `cdk diff` against Dev as a PR comment.
2. `deploy-dev.yml` (push to main): assume the Dev OIDC role → run migrations → `cdk deploy --all` → upload the web build to S3 + CloudFront invalidation of `/index.html` only → smoke test (`/health`, login page loads).
3. `release.yml` (tag `v*`): the same artefacts promoted to Test, then Prod, each behind a GitHub Environment with required reviewers. Prod uses a Lambda alias with CodeDeploy canary (10% for 5 minutes), with auto-rollback on alarm.

**Quality gates**

| Gate | Threshold |
| --- | --- |
| Unit + integration coverage (api) | ≥ 80% lines on `records`, `photos`, `auth`; ≥ 70% overall |
| Web coverage | ≥ 60% lines; all hooks for upload and save covered |
| Lint / type errors | 0 |
| High/critical vulnerabilities | 0 (or a documented, time-boxed exception) |
| cdk-nag errors | 0 unsuppressed |
| Bundle size (web initial JS) | ≤ 250 KB gzip |
| E2E smoke (Playwright, Dev) | Scan-by-typing → add photo → save → report shows it |

**Definition of done (each backlog item)**

- [ ] Acceptance criteria from the backlog item and this spec are met and demoed
- [ ] Tests added: happy path, authorization failure, Area mismatch where relevant
- [ ] OpenAPI, `docs/SPEC.md` and any ADR are updated
- [ ] No new `cdk-nag` suppressions without a reason comment
- [ ] Logs carry the correlation id; no PII or tokens in logs
- [ ] Deployed to Dev and smoke-tested
- [ ] Reviewed by the other developer (Tech Lead ↔ Full-stack Dev cross-review)

## 12. Observability and operations

Every request is traceable from the phone to the database by one correlation id. Every business KPI in the PRD is emitted as a metric, so the pilot can be measured against the BC-06 baseline.

**Logging:** use Powertools Logger (JSON). Each line carries `correlationId` (from the `x-correlation-id` header or generated), `userId`, `areaCode`, `lotNo` (when known), `route`, `status` and `latencyMs`. Never log tokens, presigned URLs or email addresses. The web app sends errors and timings to CloudWatch RUM (BC-26), sampled at 100% in the pilot.

**Tracing:** use X-Ray via Powertools Tracer on the Lambda, with Prisma queries and S3/KMS calls as subsegments.

**Business metrics (EMF, namespace `BagCheck`, dimension `Area`)**

| Metric | Why |
| --- | --- |
| `VersionSaved`, `PhotosPerSave` | % of Lots with evidence, and volume |
| `SaveDurationMs` (client: scan → 201) | KPI: time to record per Lot |
| `UploadFailed`, `UploadRetried` | Line Wi-Fi quality |
| `VersionConflict` (409) | Concurrent edits |
| `AreaMismatchBlocked` | Poka-yoke working |
| `ReportSearchMs` | KPI: time to find a Lot's photos |

**Alarms (SNS → email / Teams webhook later)**

| Alarm | Condition |
| --- | --- |
| API 5xx | > 1% of requests for 5 min |
| API p95 latency | > 1 s for 10 min |
| Lambda throttles | > 0 for 5 min |
| Aurora capacity | ACUUtilization > 80% for 15 min (raise max ACU) |
| Aurora connections | > 80% of max |
| Upload failure rate (RUM/EMF) | > 5% for 15 min in shift hours |
| Budget | 80% / 100% forecast |

**Dashboard:** one CloudWatch dashboard per environment with API health, Lambda (duration, cold starts, errors), Aurora (ACU, connections, paused time), S3 bucket size by Area prefix, and the business metrics above.

**Runbooks (write in `docs/runbooks/`):** API 5xx spike; Aurora at max ACU or slow resume; upload failures on one line; restore a deleted photo (S3 versioning) or recover the DB (PITR); rotate the DB secret; add a new Area (admin steps + SOP); roll back a release (Lambda alias + backward-compatible migration).

**Backup and recovery:** Aurora continuous backups with PITR (35 days in Prod; storage grows automatically), plus a weekly manual snapshot copied to a second Region if GC policy requires it. S3 versioning, with optional Object Lock in governance mode once retention is agreed (BC-33). Target RPO is 15 min and RTO is 4 h for the pilot.

## 13. Testing strategy

The domain rules in section 1 and the security threats in section 7 must each have an automated test that fails if the rule is broken. Most tests run without AWS: PostgreSQL in Testcontainers and S3 through AWS Emulator (ADR-011) or an in-memory store.

| Level | Tool | Scope | Runs |
| --- | --- | --- | --- |
| Unit | Jest (api), Vitest (web) | Services, guards, DTO validation, Lot normaliser, rule checks, React hooks | every PR |
| Integration | Jest + Supertest + Testcontainers PostgreSQL | Real HTTP into Nest app, real DB with migrations + RLS, S3 via AWS Emulator (ADR-011) | every PR |
| Contract | OpenAPI drift check + typed client compile | API and web agree | every PR |
| Infra | CDK assertions (`Template.fromStack`) + cdk-nag | Bucket policy, encryption, no public access, IAM scope | every PR |
| E2E | Playwright (mobile viewport, fake camera stream) | Operator save flow, report, admin Area CRUD | Dev after deploy |
| Performance | k6 against Test | Section 8 targets, 1M seeded records, 100 virtual users | before UAT (BC-35) |
| Security | OWASP ZAP baseline on Test + manual IDOR checks | Section 7 threats | before UAT (BC-32) |
| UAT | Key users on real phones on the line | Scripts from BC-34 | S19 |

**Must-have test cases**

1. A new Lot with 5 photos saves as v1, and the report shows it.
2. Two saves on the same Lot with the same `expectedVersion`: exactly one returns 201 and the other returns 409.
3. An Operator assigned to SB opens a GR Lot: the API returns 403 `AREA_MISMATCH` and no URL is issued.
4. A body with `areaId` changed to an unassigned Area is rejected.
5. The `bagcheck_api` DB role attempts `UPDATE version` or `DELETE photo`: the database refuses.
6. RLS: with `app.user_id` set to an SB user, `SELECT` returns no GR rows even without an API filter.
7. A save with fewer photos than the Area minimum is rejected with `RULE_MIN_PHOTOS`. An update without a reason, where the Area requires one, is rejected with `REASON_REQUIRED`.
8. A presigned PUT with a different checksum or content type fails, and confirm returns `CHECKSUM_MISMATCH`.
9. Changing an Area code after first use is refused, and so is deleting an Area in use. Retire works.
10. A token with the wrong audience is rejected at API Gateway (401).
11. A retried `POST /versions` with the same `Idempotency-Key` creates one version only.
12. Pending photos older than 24 h are removed by the cleanup job.

**Test data:** a seed script (`pnpm db:seed`) creates the 4 Areas, one user per role per Area, and Lots in each state. Never copy production photos to Dev or Test.

## 14. Build plan for the agent

Eight milestones, in order. M0–M3 run fully on local Docker while the AWS accounts are being approved (BC-53–56), so procurement does not block coding. Each milestone ends with a PR, green CI and a short demo note in `docs/progress.md`.

| # | Milestone | Backlog | Acceptance criteria |
| --- | --- | --- | --- |
| M0 | Repo scaffold | BC-09, BC-58, BC-70 | pnpm monorepo, shared configs, `docker compose up` gives PostgreSQL (+ `pnpm emulator:up` for S3, ADR-011), `pnpm dev` runs web + api, PR pipeline green with placeholder tests |
| M1 | Data layer | BC-12, BC-14, BC-60, BC-62 | Prisma schema + migrations for section 4, RLS + triggers + DB roles in SQL migration, seed script, tests 5, 6 and 9 pass |
| M2 | Auth and Area access | BC-11, BC-13, BC-63, BC-65 | JWT validation (local: mock issuer), `RolesGuard` + `AreaGuard`, `/me`, `/areas`, tests 3, 4 and 10 pass |
| M3 | Core API | BC-15, BC-16, BC-18, BC-20, BC-23, BC-64 | Lot lookup, presign, confirm, save version with 409 and idempotency, rules, problem+json errors, OpenAPI committed, tests 1, 2, 7, 8 and 11 pass |
| M4 | Operator app | BC-19, BC-21, BC-22, BC-24, BC-25, BC-71 | MSAL login, Area picker, scan + manual entry, camera, compress + upload with progress/retry, draft summary, 409 UX, success screen; Playwright happy path green |
| M5 | Report and Admin | BC-27, BC-28, BC-29, BC-31, BC-61, BC-66, BC-67 | Search by Lot, gallery, history, version picker, zip, Admin Area CRUD + rules + user assignment + audit view |
| M6 | AWS infrastructure | BC-10, BC-17, BC-59, BC-69, BC-72 | CDK stacks in section 10 deploy to Dev from CI via OIDC; cdk-nag clean; spike result recorded as an ADR (Lambda vs Fargate) |
| M7 | Hardening and ops | BC-26, BC-32, BC-35, BC-33 | Section 12 metrics, alarms and dashboard; runbooks; k6 meets section 8 targets; ZAP baseline clean; lifecycle rule set; cleanup job (test 12) |

After M7, the human team runs SIT, UAT, CAB and the pilot (BC-36–46). The agent supports defect fixes under the same rules.

**Suggested first prompt to Claude Code:** "Read `docs/SPEC.md` and `CLAUDE.md`. Propose the plan for milestone M0 as a checklist, list any questions, then implement M0 only."

## 15. Open decisions and assumptions

The agent builds with the defaults below and keeps each one behind configuration, so a later answer changes values, not design.

| # | Question | Default used until decided | Owner / backlog |
| --- | --- | --- | --- |
| D1 | Exact Lot No. format and QR payload | `^[A-Z0-9-]{6,30}$`; QR text = Lot No. | Ops + Tech Lead / BC-01 |
| D2 | Lambda or ECS Fargate for the API | Lambda (arm64) | Tech Lead / BC-72 |
| D3 | Are all services available in ap-southeast-7? | Yes, Aurora Serverless v2 is offered in Thailand; confirm the PostgreSQL 16 minor version there supports 0 ACU auto-pause; fallback ap-southeast-1 via CDK context | Tech Lead / BC-07 |
| D4 | Photo retention period and Object Lock | Lifecycle to IA at 30 d, Glacier IR at 180 d; no deletion, no Object Lock in v1 | QA + GC / BC-33 |
| D5 | Area codes, admins, min photos per Area | SB, BB, GR, RP; min 1, max 10; reason required on update | Area owners / BC-68 |
| D6 | S3 key format | `photos/{areaCode}/{lotNo}/{photoId}.jpg`. This differs from the PRD's area/lot/version/photo, because one photo can be reused across versions; update the PRD if accepted | Tech Lead |
| D7 | Entra ID tenant, app registration and group-to-role mapping | App roles in token; Area membership managed in-app | GC IT / BC-11 |
| D8 | Monthly AWS budget ceiling | Set after the BC-55 estimate; budgets alarm at 50/80/100% | C-IT manager / BC-56 |
| D9 | Is a second Region needed for backup copies? | No for the pilot | GC IT |

**D10, Prod shift pattern (owner: Ops / BC-68):** the Prod database pauses after 60 min with no activity and resumes in about 15 s. If a line runs 24/7, it simply never pauses. If shifts leave long idle gaps, the warm-up schedule needs the shift start times. If even one 15 s wait is unacceptable, set Prod min ACU to 0.5 during shift hours (a scheduled `ModifyDBCluster`), at a small fixed cost.

**Assumptions:** phones on the line run current iOS or Android with camera access and Wi-Fi; users have Entra ID accounts; GC provides the AWS accounts under its landing zone with CloudTrail and GuardDuty already on; no integration with OMS or Infor LN in v1.

## Sources

- [Scaling to zero ACUs with automatic pause and resume for Aurora Serverless v2](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html) (AWS docs)
- [Introducing scaling to 0 capacity with Amazon Aurora Serverless v2](https://aws.amazon.com/blogs/database/introducing-scaling-to-0-capacity-with-amazon-aurora-serverless-v2) (AWS Database Blog: RDS Proxy prevents auto-pause)
- [Aurora serverless in additional Regions, including Asia Pacific (Thailand)](https://aws.amazon.com/about-aws/whats-new/2026/08/amazon-aurora-serverless-performance-improvement-additional-regions/) (AWS What's New, Aug 2026)
- [Supported Regions and engines for Aurora Serverless v2](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.Aurora_Fea_Regions_DB-eng.Feature.ServerlessV2.html) (check during BC-07)
