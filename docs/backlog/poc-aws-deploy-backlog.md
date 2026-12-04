# Backlog: POC deployment to the current AWS account

- Status: Active (replaces the full Dev / Staging / Prod plan for now)
- Date: 2026-12-03
- Scope owner: Tech Lead (@Teetat)
- Full plan for later: [deploy-pipeline-backlog.md](deploy-pipeline-backlog.md). Its account
  findings F1–F11 still apply and are referenced here.

> **As built (2026-12-04):** the POC runs inside the Happy Path setup, as recorded in
> [ADR-013](../adr/013-poc-on-happy-path-account.md), which wins where this plan differs:
> Fargate on the Happy Path cluster instead of Lambda, API Gateway in front instead of CloudFront
> (the account needs AWS verification first), RDS for PostgreSQL micro instead of Aurora (free
> plan account), and `pnpm poc:deploy` from a developer machine instead of GitHub Actions. The
> stories below stay as the plan for the parts not built yet.

## Goal

Show BagCheck running on AWS: a phone on the line opens an HTTPS link, signs in, scans or types
a Lot, takes photos and saves a version. Every merge to `main` redeploys it from GitHub Actions.

**In scope:** one environment, `poc`, in the account the Tech Lead signs in to, in
**ap-southeast-2 (Sydney)**, the only Region its SCPs allow (F1). It is deployed by CDK from GitHub
Actions through OIDC. Synthetic seed data only.

**Out of scope until after the POC:**

- Staging and Prod.
- Canary deploys.
- A separate account per environment.
- The GC requests (Region, quotas, cost tags, organization CloudTrail).
- Custom domain.
- The M7 observability set.

## POC rules

| Rule                                                                                                                                                                                                                        | Why                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **No real data.** Seed and test Lots only; no photos from the real line, no real employee names.                                                                                                                            | The data sits in Sydney (cross-border under PDPA, F2) in a shared sandbox account (F5). |
| Never touch the other project in the account (`happy-path-*`, the default `CDKToolkit`, its GitHub role).                                                                                                                   | F5. BagCheck uses its own CDK qualifier and its own `Bagcheck-Poc-*` stack names.       |
| The SPEC section 7 controls that don't depend on GC stay on: KMS encryption, Secrets Manager, private bucket with TLS only, least-privilege roles, OIDC (no AWS keys in GitHub), no NAT, CSP and security headers, cdk-nag. | A POC still shows the real design. Relaxing these would make the result misleading.     |
| Each relaxation is listed below and approved by the Tech Lead.                                                                                                                                                              | CLAUDE.md: never weaken a security control silently.                                    |
| Easy to remove: `RemovalPolicy.DESTROY` on everything, and one command tears it down (after asking).                                                                                                                        | No real data to keep. Costs stop when it is removed.                                    |

### Accepted POC exceptions (to record in ADR-013)

| SPEC item                                        | POC                                                                                   | Before real use                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Section 10: 3 environments, 3 accounts           | 1 environment in a shared account                                                     | Full plan, Staging and Prod                      |
| D3: Region ap-southeast-7                        | ap-southeast-2                                                                        | GC enables ap-southeast-7, or Sydney is approved |
| SEC-08: WAF on CloudFront                        | Only if the POC-02 probe shows it is allowed (F4). Otherwise HTTP API throttling only | WAF required                                     |
| SEC-13: CloudTrail, S3 access logs               | The account's 90-day CloudTrail event history                                         | Organization trail or our own                    |
| Section 9: cost tags and budgets per environment | Tags on every resource; one SNS cost alert (cost tags need GC, F10)                   | Per-environment budgets                          |
| Section 11: release pipeline, canary             | Deploy on merge only                                                                  | `release.yml` + canary                           |
| Prod `RETAIN`                                    | `DESTROY`                                                                             | `RETAIN`                                         |

## Stories

Points are relative (Fibonacci); velocity isn't known yet. 🔒 = needs the Tech Lead's approval
before it runs (it creates billable resources, IAM trust or network exposure).

| ID     | Story                                                                      |    Pts | Depends on     | 🔒  |
| ------ | -------------------------------------------------------------------------- | -----: | -------------- | --- |
| POC-01 | ADR-013: POC on the shared sandbox account, with its exceptions            |      1 | —              |     |
| POC-02 | Permission probe: what the SCPs let us create                              |      3 | POC-04         | 🔒  |
| POC-03 | CDK app scaffold (`infra/`), `Poc` stage, cdk-nag, tests                   |      5 | POC-01         |     |
| POC-04 | CDK bootstrap `bcpoc` + GitHub OIDC deploy role + GitHub Environment `poc` |      3 | POC-03         | 🔒  |
| POC-05 | Network and security: VPC, endpoints, KMS key, secrets                     |      5 | POC-03         | 🔒  |
| POC-06 | Data: Aurora Serverless v2 + photo bucket                                  |      5 | POC-05         | 🔒  |
| POC-07 | API packaging for Lambda                                                   |      5 | —              |     |
| POC-08 | API stack: Lambda + HTTP API                                               |      5 | POC-06, POC-07 | 🔒  |
| POC-09 | Migration and seed Lambda                                                  |      3 | POC-06, POC-07 |     |
| POC-10 | Web stack: CloudFront, headers, WAF if allowed                             |      5 | POC-02, POC-08 | 🔒  |
| POC-11 | Pipelines: `deploy-poc.yml`, plus synth and cdk-nag on PRs                 |      5 | POC-04…POC-10  |     |
| POC-12 | Cost alert and teardown                                                    |      2 | POC-03         | 🔒  |
| POC-13 | Real-phone test, latency and cold-start measurements                       |      2 | POC-11         |     |
|        | **Total (one sprint for two developers, to confirm in planning)**          | **49** |                |     |

Suggested order: POC-01, POC-03 and POC-07 run in parallel. Then POC-04 and POC-02 (the probe
decides POC-10), then POC-05, 06, 08, 09 and 10, and finally POC-11, 12 and 13.

---

### POC-01 · ADR-013: POC on the shared sandbox account (1)

- [ ] `docs/adr/013-poc-on-shared-account.md` records:
  - [ ] the scope and the POC rules above;
  - [ ] the exceptions table;
  - [ ] the account findings that drove it (F1, F2, F4, F5, F6, F7, F10);
  - [ ] what must change before Staging or Prod.
- [ ] `docs/adr/README.md` and `docs/progress.md` link to it.

### POC-02 · Permission probe (3) 🔒

So that we learn what the SCPs block before building on it (F1, F4).

- [ ] A throwaway CDK stack, `Bagcheck-Poc-Probe`, deployed with the `bcpoc` bootstrap, creates and
      then deletes:
  - [ ] an IAM role;
  - [ ] a Lambda in a VPC subnet;
  - [ ] a KMS key (scheduled for deletion afterwards, minimum 7 days);
  - [ ] a private S3 bucket with OAC;
  - [ ] a CloudFront distribution;
  - [ ] a custom resource that creates a WAF web ACL in us-east-1.
- [ ] Each one is recorded as allowed or blocked in `docs/aws-account.md` (no account IDs).
- [ ] The outcome decides POC-10's WAF option.

### POC-03 · CDK app scaffold (5)

- [ ] `infra/` is a pnpm workspace package: CDK v2, TypeScript strict, ESM, the same lint and format
      rules as the rest.
- [ ] One `Poc` stage now. Its settings come from `cdk.json` context, so Staging and Prod can be
      added later without restructuring.
- [ ] Account and Region come from the GitHub Environment variables
      (`-c account=… -c region=ap-southeast-2`) and from the developer's shell locally. They are
      never committed.
- [ ] Every resource is tagged `app=bagcheck`, `env=poc`, `owner`, `cost-center`. Names are
      prefixed `bagcheck-poc`.
- [ ] cdk-nag AwsSolutionsChecks run at synth; any suppression needs a reason. CDK assertion tests
      cover the security-relevant properties of each stack.

### POC-04 · Bootstrap, OIDC role, GitHub Environment (3) 🔒

- [ ] `cdk bootstrap` runs with qualifier `bcpoc` and toolkit stack `CDKToolkit-bagcheck-poc`, in
      Sydney only. The default `CDKToolkit` is not touched (F5).
- [ ] One deploy role trusts the **existing** GitHub OIDC provider (F6) for
      `repo:teetat-nit/BaggingCheck:environment:poc` only. It may assume only the `bcpoc`
      bootstrap roles.
- [ ] The GitHub Environment `poc` allows deploys from `main` only. Its variables hold the
      account ID and Region; there are no AWS keys anywhere.
- [ ] The commands are in `infra/README.md` and can be run again.

### POC-05 · Network and security (5) 🔒

- [ ] VPC `10.20.0.0/22` in 2 AZs (clear of `172.31.0.0/16` and `10.0.0.0/16`, F7):
  - [ ] private-isolated subnets for Aurora;
  - [ ] private subnets for Lambda;
  - [ ] **no NAT gateway**.
  - [ ] It uses 1 of the 3 free VPCs.
- [ ] Endpoints: S3 gateway (free) and interface endpoints for Secrets Manager, KMS and CloudWatch
      Logs, in 1 AZ. These are the main fixed cost of the POC; POC-12 prices them.
- [ ] A KMS key with rotation.
- [ ] Secrets Manager holds the DB master secret, one secret per DB role (migrator, api, readonly)
      and the sign-in signing key (ADR-009). Rotation can wait until after the POC.
- [ ] Security groups allow only Lambda to Aurora on 5432 and Lambda to the endpoints on 443.

### POC-06 · Data (5) 🔒

- [ ] Aurora PostgreSQL 16 Serverless v2 (F3): one writer, min 0 / max 2 ACU, auto-pause after
      5 min, Standard storage, backups 1–7 days, encrypted with the POC key, `DESTROY`.
- [ ] Photo bucket:
  - [ ] Block Public Access, deny non-TLS, SSE-KMS with the POC key, versioning.
  - [ ] Abort incomplete multipart uploads after 1 day; expire objects after 30 days (POC only,
        keeps cost and data down).
  - [ ] CORS allows PUT and GET from the POC CloudFront origin only.

### POC-07 · API packaging for Lambda (5)

- [ ] A Lambda entry point wraps the existing Nest app (`@codegenie/serverless-express`) and caches
      it between invocations. `pnpm dev` is unchanged.
- [ ] An esbuild single-file bundle for arm64 that includes the Prisma client and the pg adapter.
- [ ] At cold start, config reads the DB credentials and the signing key from Secrets Manager and
      caches them. DB connections use TLS `verify-full` with the RDS CA bundle.
- [ ] Unit tests cover the config loader, and a local test invokes the handler with an API Gateway
      event.

### POC-08 · API stack (5) 🔒

- [ ] Lambda: arm64, 1024 MB, private subnets, its own least-privilege role:
  - [ ] S3 Put and Get on `photos/*`;
  - [ ] KMS on the POC key;
  - [ ] read on its secrets.
- [ ] Reserved concurrency 10.
- [ ] HTTP API with access logs and throttling, which is the only rate limit if WAF is blocked.
- [ ] `CORS_ALLOWED_ORIGINS` is set to the CloudFront origin. `/health` never opens a DB
      connection.

### POC-09 · Migration and seed Lambda (3)

- [ ] It runs the DB bootstrap (roles and grants), then `prisma migrate deploy` as the migrator,
      then the seed (synthetic Areas, users, Lots), with the seed password from a secret.
- [ ] The pipeline invokes it before the API is updated, and a failure stops the deploy.

### POC-10 · Web stack (5) 🔒

- [ ] A private web bucket served by CloudFront with OAC, on the default `*.cloudfront.net` HTTPS
      domain. The phone camera needs HTTPS.
- [ ] SPA routing: unknown paths return `index.html`.
- [ ] Hashed assets get a long cache; `index.html` gets no cache.
- [ ] `/api/*` goes to the HTTP API, uncached, on the same origin, so no CORS is needed for the API
      and the refresh cookie stays first-party.
- [ ] A response headers policy sets CSP (including the photo bucket domain), HSTS,
      `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy: camera=(self)`.
- [ ] WAF, per the POC-02 result:
  - [ ] If allowed: a web ACL with the managed rules and a rate rule of 1,000 requests per 5 min.
  - [ ] If blocked: the exception is recorded in ADR-013.
- [ ] A test checks that the production web build has no dev S3 rewrite (ADR-012).

### POC-11 · Pipelines (5)

- [ ] `deploy-poc.yml` runs on push to `main` and by manual trigger, in the `poc` environment,
      one run at a time:
  1. Build.
  2. Assume the OIDC role.
  3. `cdk deploy`.
  4. Run the migration and seed Lambda.
  5. Upload the web build and invalidate `/index.html`.
  6. Smoke test (`/api/v1/health`, login page).
  7. Playwright happy path with `E2E_BASE_URL` set to the POC URL.
- [ ] `pr.yml` adds `cdk synth`, cdk-nag and the infra tests to `quality`. There is no AWS access
      from PRs during the POC.
- [ ] The POC URL appears in the job summary.

### POC-12 · Cost alert and teardown (2) 🔒

- [ ] Before the first deploy, `docs/cost.md` prices the POC in Pricing Calculator for Sydney:
      interface endpoints, Aurora (paused most of the time), storage, KMS, CloudFront and WAF.
- [ ] One AWS Budget, `bagcheck-poc`, with alerts at 50%, 80% and 100% of the approved monthly
      amount, emailed to the Tech Lead. The existing account budget is not touched.
- [ ] `pnpm infra:destroy:poc` and the manual steps (empty the buckets, schedule the key deletion)
      are documented. It is run only after asking.

### POC-13 · Real-phone test and measurements (2)

- [ ] On the POC URL, with iOS 16+ Safari and Android 10+ Chrome, test the camera, the scanner
      (QR and PDF417), upload and save (spike BC-03).
- [ ] Measure from Thailand:
  - [ ] latency of the Lot lookup and the save;
  - [ ] time to upload 5 photos;
  - [ ] Lambda cold start;
  - [ ] the first request after the DB paused.

  Compare them with the SPEC section 8 targets. This also answers part of BC-72 (Lambda vs Fargate).

- [ ] Results go in `docs/progress.md`. Defects become tickets.

## POC done when

- [ ] The POC URL works over HTTPS on a real phone: sign in, scan or type a Lot, take photos, save,
      and see the Saved screen.
- [ ] A merge to `main` redeploys it with no manual step, and the Playwright happy path passes
      against it.
- [ ] cdk-nag is clean, or every suppression has a reason. No AWS keys, account IDs or secrets are
      in the repo.
- [ ] The cost alert is live, and teardown is documented and tested once on the probe stack.
- [ ] ADR-013 lists every exception, and `docs/progress.md` has the measurements.
