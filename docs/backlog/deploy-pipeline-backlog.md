# Backlog: deployment pipeline and AWS environments (Dev, Staging, Prod)

- Status: **Deferred** (2026-12-03). The current scope is the POC: [poc-aws-deploy-backlog.md](poc-aws-deploy-backlog.md). This full plan applies after the POC.
- Date: 2026-12-03
- Milestone: M6 "AWS infrastructure" (BC-10, BC-17, BC-59, BC-69, BC-72), plus the release path to
  Staging and Prod from SPEC section 11
- Source of truth: [SPEC](../SPEC.md) sections 7, 9, 10, 11 and 12; [ADR-000](../adr/000-well-architected-priorities.md)

## Goal

Every merge to `main` deploys to **Dev** automatically. A release tag `v*` promotes **the same
build** to **Staging** and then **Prod**, each behind a manual approval. Everything is created by
AWS CDK from GitHub Actions through OIDC, with no long-lived AWS keys and nothing built in the
console.

| Environment | SPEC name | Deploy trigger                   | Approval                    | Data                                             |
| ----------- | --------- | -------------------------------- | --------------------------- | ------------------------------------------------ |
| Dev         | dev       | push to `main`                   | none                        | seed data; can be destroyed                      |
| Staging     | test      | tag `v*`                         | GitHub Environment reviewer | synthetic or anonymised only (SIT/UAT)           |
| Prod        | prod      | same tag, after Staging sign-off | reviewer + CAB (BC-41)      | real data; DB and bucket kept on delete (RETAIN) |

## AWS account check results (2026-12-03, read-only)

These are the results of DEP-02 for the account the Tech Lead signs in to. Account, organization and
policy IDs are deliberately not recorded here.

| #   | Finding                                                                                                                                                                                                                                             | Impact on this backlog                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | The account is a **member of an AWS Organization**. Its service control policies (SCPs) deny most actions outside **ap-southeast-2 (Sydney)**. CloudFormation, EC2, Lambda and GuardDuty calls in ap-southeast-1 and us-east-1 were refused.        | Sydney is the only Region we can deploy to today.                                                                                                              |
| F2  | **ap-southeast-7 (Thailand) is not opted in**, and an SCP blocks even checking or enabling it.                                                                                                                                                      | The SPEC Region (D3) needs GC to enable it, or a decision to use Sydney (P4).                                                                                  |
| F3  | Sydney offers **Aurora PostgreSQL 16 Serverless v2 with min 0 ACU** (auto-pause) and the `db.serverless` class.                                                                                                                                     | The SPEC cost model works in Sydney.                                                                                                                           |
| F4  | **CloudFormation in us-east-1 is denied**, but WAF and ACM can be read there. CloudFront's WAF web ACL and certificates must live in us-east-1.                                                                                                     | DEP-14 cannot use a us-east-1 CDK stack. Either GC allows CloudFormation in us-east-1 for these resources, or the web ACL is created another way (see DEP-14). |
| F5  | The account already holds **another project**: `happy-path-*` stacks (VPC with a NAT gateway, ECS, DynamoDB), a default-qualifier `CDKToolkit` bootstrap (v34), and a GitHub deploy role for a different repository.                                | Now **four** workloads share one account. Isolation (ADR-013) matters even more. Never touch the default bootstrap or the other project's resources.           |
| F6  | A **GitHub OIDC identity provider already exists** (audience `sts.amazonaws.com`).                                                                                                                                                                  | DEP-07 reuses it and only adds roles; creating a second provider would fail.                                                                                   |
| F7  | **VPC quota is 5** in Sydney; 2 are used (default and `happy-path`).                                                                                                                                                                                | Exactly 3 left for Dev, Staging and Prod. Request an increase in DEP-00 before anything else needs a VPC.                                                      |
| F8  | **Lambda concurrency quota is 400.**                                                                                                                                                                                                                | Enough for Prod reserved concurrency of 50 plus Dev and Staging.                                                                                               |
| F9  | **No CloudTrail trail** is visible in Sydney, GuardDuty status cannot be read (denied by SCP), and **account-level S3 Block Public Access is not set**.                                                                                             | SEC-04 and SEC-13 gaps. Ask GC whether the organization covers them; otherwise add them in DEP-03.                                                             |
| F10 | Cost allocation tags cannot be managed from this account (only the organization's management account can). One account budget exists ("My Monthly Cost Budget", USD 100). Last month's net spend was about USD 0, so credits appear to cover usage. | DEP-03: GC must activate the BagCheck tags. Per-environment budgets need those tags. Check whether credits will also cover Prod.                               |
| F11 | The IAM summary shows root MFA as not enabled. In an organization the root user may be managed centrally.                                                                                                                                           | Confirm with GC (DEP-00).                                                                                                                                      |

**What this means:** with its credits, single Region and shared tenants, the account looks like a
POC or sandbox account. It suits **Dev** and probably **Staging**. The recommendation for **Prod
with real data** is an account in GC's landing zone, in the approved Region. That needs an
answer from GC before Sprint 2 (P1, P4).

## Decisions needed before the sprint starts

| #   | Decision                                                                     | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Who                       |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| P1  | **All 3 environments in one AWS account.** SPEC section 10 plans 3 accounts. | Accept for Dev and Staging with the isolation controls below, recorded as ADR-013. For Prod, ask GC for a landing-zone account now (F5, F9 and F10 make this account a poor home for real data). If GC cannot provide one in time, Prod can start here and move before the pilot go-live: while Prod is still empty, that is a configuration change.                                                                                                                                                                      | Tech Lead + GC IT         |
| P2  | Sprint order: M5 (Report and Admin) is not built yet.                        | Run this backlog alongside M5 only if a second developer takes it. Otherwise finish M5 first. CLAUDE.md says one milestone at a time.                                                                                                                                                                                                                                                                                                                                                                                     | Tech Lead                 |
| P3  | Monthly budget ceiling (D8) for the 3 environments                           | Set it from the BC-55 Pricing Calculator estimate before DEP-03                                                                                                                                                                                                                                                                                                                                                                                                                                                           | C-IT manager              |
| P4  | Region (D3)                                                                  | The SCPs allow **only ap-southeast-2 (Sydney)** (F1, F2). Build Dev in Sydney now: the Region is a CDK context value, so moving later is configuration plus a redeploy. Ask GC to enable ap-southeast-7 (or approve Sydney) for Staging and Prod. **PDPA:** storing Thai shop-floor photos in Australia is a cross-border transfer, so GC or Legal must confirm it is acceptable. Expect about 100–130 ms more round-trip latency from Thailand; the SPEC section 8 targets still look reachable, and DEP-22 measures it. | Tech Lead + GC IT + Legal |
| P5  | API URL                                                                      | Serve the API through the same CloudFront distribution at `/api/*`: one origin, so no CORS and the refresh cookie stays first-party. Alternative: a separate API domain with SEC-10 CORS.                                                                                                                                                                                                                                                                                                                                 | Tech Lead                 |
| P6  | Custom domain + TLS certificate                                              | Use the default CloudFront domain for Dev and Staging. Prod domain later (needs DNS owner).                                                                                                                                                                                                                                                                                                                                                                                                                               | GC IT                     |

### Single-account isolation controls (draft content for ADR-013)

One account means a mistake in Dev can reach Prod unless each environment is fenced off.
These controls are part of the stories below:

1. **Separate CDK bootstrap per environment** (custom qualifier, e.g. `bcdev`, `bcstg`, `bcprd`). Each
   deploy role is limited to its own stacks (`Bagcheck-<Env>-*`) and runs under the permission
   boundary.
2. **One GitHub OIDC role per environment.** The trust is tied to the repo and to the GitHub
   Environment claim (`environment:dev|staging|production`). The Prod role can be assumed only from the
   `production` environment, which has required reviewers and accepts tags `v*` only.
3. **Separate KMS key, secrets, VPC and bucket per environment.** The key policy allows only that
   environment's roles, so a Dev role cannot read Prod photos or the Prod DB secret. No VPC peering.
4. **Tags on everything** (`app`, `env`, `owner`, `cost-center`), activated as cost allocation tags so
   the bill and budgets split by environment.
5. **Reserved Lambda concurrency for Prod**, because the account's concurrency quota is shared and a
   Staging load test (k6, M7) must not starve Prod.
6. **Human access**: day-to-day console users get read-only on Prod resources; changes to Prod go
   through the pipeline.

Residual risk, accepted until Prod moves to its own account:

- An account admin can still change every environment.
- Service quotas are shared.
- Account-wide settings (CloudTrail, GuardDuty, S3 Block Public Access) affect all three environments.

## Stories

Points are relative (Fibonacci). Team velocity is not known yet, so the sprint split below is a
proposal: adjust the cut line after planning poker. 🔒 marks work that needs explicit approval
before it runs (CLAUDE.md: IAM trust, KMS policies, network exposure, paid services, deploys to
Staging or Prod).

| ID     | Story                                                                      |    Pts | Sprint | Depends on     | 🔒  |
| ------ | -------------------------------------------------------------------------- | -----: | :----: | -------------- | --- |
| DEP-00 | Requests to GC: Region, us-east-1, quotas, tags, CloudTrail, Prod account  |      2 |   1    | DEP-02         |     |
| DEP-01 | ADR-013: three environments in one account                                 |      2 |   1    | P1             |     |
| DEP-02 | Check the AWS account and Region (read-only) — **mostly done**, see F1–F11 |      1 |   1    | —              |     |
| DEP-03 | Cost guardrails first: tags, budgets, anomaly monitor                      |      2 |   1    | DEP-02, P3     | 🔒  |
| DEP-04 | Spike BC-72: Lambda vs Fargate, recorded as an ADR                         |      5 |   1    | —              |     |
| DEP-05 | CDK app scaffold with Dev / Staging / Prod stages, cdk-nag, tests          |      5 |   1    | DEP-01         |     |
| DEP-06 | Per-environment CDK bootstrap and scoped deploy roles                      |      5 |   1    | DEP-05         | 🔒  |
| DEP-07 | GitHub OIDC roles and GitHub Environments                                  |      3 |   1    | DEP-06         | 🔒  |
| DEP-08 | NetworkStack                                                               |      5 |   1    | DEP-05         | 🔒  |
| DEP-09 | SecurityStack: KMS key and DB secret                                       |      3 |   1    | DEP-05         | 🔒  |
| DEP-10 | DataStack: Aurora Serverless v2 and photo bucket                           |      8 |   1    | DEP-08, DEP-09 | 🔒  |
| DEP-11 | API packaging for Lambda                                                   |      5 |   1    | DEP-04         |     |
| DEP-12 | ApiStack: Lambda, HTTP API, authorizer                                     |      5 |   1    | DEP-10, DEP-11 | 🔒  |
| DEP-13 | Migration Lambda (DB bootstrap and `prisma migrate deploy`)                |      5 |   1    | DEP-10, DEP-11 |     |
| DEP-14 | WebStack: CloudFront, WAF, security headers                                |      8 |   1    | DEP-12         | 🔒  |
| DEP-15 | PR pipeline: `cdk synth`, cdk-nag, infra tests, `cdk diff` comment         |      3 |   1    | DEP-05, DEP-07 |     |
| DEP-16 | `deploy-dev.yml`: deploy on merge, smoke and E2E on Dev                    |      5 |   1    | DEP-07…DEP-15  |     |
| DEP-17 | Accounts and data per environment (seed vs first admin)                    |      3 |   2    | DEP-13         |     |
| DEP-18 | `release.yml`: promote one build to Staging, then Prod                     |      8 |   2    | DEP-16         | 🔒  |
| DEP-19 | Prod canary: Lambda alias + CodeDeploy 10% for 5 min, rollback on alarm    |      5 |   2    | DEP-18         | 🔒  |
| DEP-20 | Baseline alarms, log retention, SNS (rest of observability is M7)          |      3 |   2    | DEP-12         |     |
| DEP-21 | Rollback runbook, rehearsed on Staging                                     |      2 |   2    | DEP-18         |     |
| DEP-22 | Real-phone camera and scanner check over HTTPS on Dev (spike BC-03)        |      2 |   2    | DEP-16         |     |
|        | **Sprint 1: Dev live from CI (M6 acceptance)**                             | **72** |        |                |     |
|        | **Sprint 2: Staging and Prod promotion**                                   | **23** |        |                |     |

If Sprint 1 is too big for the team, move DEP-14's WAF part and DEP-04 to Sprint 2 and run
Dev on the default Lambda choice (D2). M6 is accepted when DEP-16 is green and DEP-04 is recorded.

---

### DEP-01 · ADR-013: three environments in one account (2)

So that the deviation from SPEC section 10 is a conscious, reviewable decision.

- [ ] `docs/adr/013-single-account-environments.md` records context, decision, the isolation
      controls above, residual risk, and the trigger and steps to move Prod to its own account.
- [ ] SPEC section 10 environment table, `docs/adr/README.md` and `CLAUDE.md` point to it.
- [ ] Signed off by the Tech Lead and GC IT (P1).

### DEP-00 · Requests to GC (2)

So that the organization's guardrails don't block the sprint halfway through. The Tech Lead sends
one request to GC IT and tracks the answers here:

- [ ] Region: enable ap-southeast-7 for this account, or confirm Sydney is approved for BagCheck
      data, including PDPA cross-border transfer (F1, F2, P4).
- [ ] us-east-1: allow CloudFormation, WAF (CLOUDFRONT scope) and ACM for `Bagcheck-*` stacks. These
      are only the global edge pieces of CloudFront (F4).
- [ ] Raise the Sydney VPC quota from 5 to 10 (F7).
- [ ] Activate the cost allocation tags `app`, `env`, `owner` and `cost-center` from the management
      account (F10).
- [ ] Confirm whether an organization CloudTrail trail, GuardDuty and account-level S3 Block Public
      Access are provided centrally, and confirm root MFA (F9, F11).
- [ ] Provide a landing-zone account for Prod, or accept ADR-013 for Prod too (P1).
- [ ] Ask for the list of SCPs, so later stories can check permissions before they run.

### DEP-02 · Check the AWS account and Region, read-only (1)

So that the stories are sized on facts, not assumptions.

- [x] Done 2026-12-03: Organization and SCPs, Region, Aurora availability, quotas, existing
      workloads, GitHub OIDC provider, CloudTrail, Block Public Access, budgets (F1–F11 above).
- [ ] Still open:
  - [ ] Existing VPC CIDRs in Sydney. The default VPC is `172.31.0.0/16` and `happy-path` uses
        `10.0.0.0/16`, so pick BagCheck ranges outside both, e.g. `10.20.0.0/22` (Dev),
        `10.21.0.0/22` (Staging), `10.22.0.0/22` (Prod).
  - [ ] After GC answers DEP-00, re-check what changed.
  - [ ] Move the findings into `docs/aws-account.md`, with no account ID, ARN or secret.

### DEP-03 · Cost guardrails first (2) 🔒

So that nothing is billed without a ceiling and an alarm (SPEC section 9).

- [ ] The tags `app`, `env`, `owner` and `cost-center` are activated as cost allocation tags. GC must
      do this from the management account (F10).
- [ ] One AWS Budget per environment (filtered by the `env` tag) plus one for the account. Alerts at
      50%, 80% and 100% go to SNS, then email the Tech Lead. Amounts come from P3. Leave the
      existing "My Monthly Cost Budget" alone; it belongs to the account owner.
- [ ] If GC does not cover them (F9): enable account-level S3 Block Public Access and a CloudTrail
      trail (management events, encrypted, kept 90 days) for SEC-04 and SEC-13. 🔒 These affect
      the other project in the account too, so tell its owner first.
- [ ] A Cost Anomaly Detection monitor is on.
- [ ] `docs/cost.md` lists each resource per environment with its Pricing Calculator line (BC-55).
      It marks the fixed monthly floor (interface endpoints, WAF, KMS, Aurora storage) and says
      Staging can be destroyed when idle.

### DEP-04 · Spike BC-72: Lambda vs Fargate, recorded as an ADR (5)

So that the API runtime is chosen on measured cold start and cost (D2).

- [ ] Time-boxed to 3 days.
- [ ] Measures NestJS cold start on arm64 Lambda with the esbuild bundle against the 1.5 s p95 target.
- [ ] Compares monthly cost for pilot and full-rollout volumes (SPEC section 8).
- [ ] The result is an ADR. The default stays Lambda unless it misses the target.

### DEP-05 · CDK app scaffold (5)

- [ ] `infra/` is a pnpm workspace package: CDK v2, TypeScript strict, one app with stages
      `Dev`, `Staging` and `Prod`.
- [ ] Per-stage settings (ACU min/max, backup days, log retention, AZ count for endpoints,
      RETAIN) live in `cdk.json` context.
- [ ] **Account ID and Region are not in the repo.** They come from GitHub Environment variables,
      passed as `-c account=… -c region=…` (CLAUDE.md: never hard-code account IDs or Regions).
- [ ] Every resource is tagged (DEP-03 tags). Names are prefixed `bagcheck-<env>`.
- [ ] `cdk-nag` AwsSolutionsChecks run on synth. Suppressions need a reason comment.
- [ ] CDK assertion tests (`Template.fromStack`) cover the security-critical properties of each
      stack as it is added.

### DEP-06 · Per-environment CDK bootstrap and scoped deploy roles (5) 🔒

- [ ] There are three bootstraps, each with its own qualifier and toolkit stack name (e.g.
      `CDKToolkit-bagcheck-dev`), in the main Region. They are bootstrapped in us-east-1 too only if
      DEP-00 gets CloudFormation allowed there (F4).
- [ ] The existing default `CDKToolkit` (qualifier `hnb659fds`) belongs to the other project and
      is never modified or reused (F5).
- [ ] The bootstrap template is customised so that each environment's deploy and CloudFormation
      execution roles:
  - [ ] carry the permission boundary;
  - [ ] can act only on `Bagcheck-<Env>-*` stacks and on resources tagged with that `env`.
- [ ] A test (a `cdk deploy` of a Prod stack with Dev credentials, in a dry run or policy simulator)
      proves that Dev cannot change Prod.
- [ ] The bootstrap commands are in `infra/README.md` and can be run again.

### DEP-07 · GitHub OIDC roles and GitHub Environments (3) 🔒

- [ ] **Reuse the existing GitHub OIDC identity provider** (F6). The BagCheck stacks reference it by
      ARN and never create, change or delete it, because the other project uses it too.
- [ ] Three roles, each trusting only `repo:<org>/<repo>:environment:<env>` with audience
      `sts.amazonaws.com`. Each role may assume only its own environment's bootstrap roles (SEC-12).
- [ ] A fourth read-only role (lookup and diff) lets PRs post `cdk diff` for Dev.
- [ ] GitHub Environments:
  - [ ] `dev`: `main` branch only.
  - [ ] `staging`: tags `v*`, required reviewer.
  - [ ] `production`: tags `v*`, required reviewers, wait timer optional.
- [ ] No AWS access keys are stored in GitHub.

### DEP-08 · NetworkStack (5) 🔒

- [ ] Needs the VPC quota increase from DEP-00: only 3 VPCs are free today (F7).
- [ ] A VPC per environment with 2 AZs and CIDRs that don't overlap with the default and
      `happy-path` VPCs (DEP-02):
  - [ ] private-isolated subnets for Aurora;
  - [ ] private subnets for Lambda;
  - [ ] **no NAT gateway** (SEC-07).
- [ ] Endpoints:
  - [ ] S3 gateway endpoint.
  - [ ] Interface endpoints for Secrets Manager, KMS and CloudWatch Logs: 1 AZ in Dev and Staging,
        2 AZ in Prod.
- [ ] Security groups allow only Lambda to Aurora on 5432 and Lambda to the endpoints on 443.
      Assertion tests cover this.

### DEP-09 · SecurityStack: KMS key and DB secret (3) 🔒

- [ ] One customer-managed KMS key per environment, with rotation on. The key policy names only that
      environment's roles (SEC-04, SEC-11).
- [ ] Secrets Manager holds secrets for the DB master user and for each least-privilege role
      (`bagcheck_migrator`, `bagcheck_api`, `bagcheck_readonly`), with 30-day rotation (SEC-06).
- [ ] The local sign-in signing key (`AUTH_LOCAL_SIGNING_KEY`, ADR-009) is a per-environment secret.
      It is never an environment variable in the template.

### DEP-10 · DataStack: Aurora Serverless v2 and photo bucket (8) 🔒

- [ ] Aurora PostgreSQL 16 Serverless v2 with one writer, encrypted with the environment's key:
  - [ ] Dev and Staging: min 0 / max 2 ACU, auto-pause after 5 min, backups 7 days.
  - [ ] Prod: min 0 / max 4 ACU, auto-pause after 60 min, backups 35 days, deletion protection,
        RETAIN.
  - [ ] Standard storage, no RDS Proxy (SPEC section 9).
- [ ] Photo bucket:
  - [ ] Block Public Access, deny non-TLS, require SSE-KMS with the environment's key, versioning.
  - [ ] Lifecycle per D4; abort incomplete multipart uploads after 1 day.
  - [ ] CORS allows PUT and GET only from that environment's CloudFront origin (closes ADR-011 q5 /
        ADR-012 point 3).
  - [ ] RETAIN in Prod.
- [ ] Prod has the warm-up schedule (EventBridge Scheduler), with shift times from D10.
- [ ] Assertion tests cover encryption, public access, the TLS policy and RETAIN in Prod.

### DEP-11 · API packaging for Lambda (5)

- [ ] A Lambda entry point wraps the existing Nest app (`@codegenie/serverless-express`). The app
      instance is cached across invocations. `nest start` locally is unchanged.
- [ ] The esbuild bundle is a single file for arm64. The Prisma client and the pg adapter work
      inside it.
- [ ] Config loads DB credentials and the signing key from Secrets Manager at cold start and caches
      them (SEC-06). TLS to Aurora is `verify-full` with the RDS CA bundle.
- [ ] Unit tests cover the config loader. A local `sam`-free smoke test invokes the handler with an
      API Gateway event.

### DEP-12 · ApiStack: Lambda, HTTP API, authorizer (5) 🔒

- [ ] One Lambda: arm64, 1024 MB, in the private subnets, with its own least-privilege role:
  - [ ] S3 Put and Get on `photos/*` only;
  - [ ] KMS GenerateDataKey and Decrypt on the environment's key;
  - [ ] read on its own secrets (SEC-11).
- [ ] Reserved concurrency: about 50 in Prod, lower in Dev and Staging.
- [ ] HTTP API with access logs and throttling. The JWT authorizer follows ADR-009 (local issuer
      now, Entra later).
- [ ] `CORS_ALLOWED_ORIGINS` is set to the environment's CloudFront origin only (SEC-10).
- [ ] `/health` never opens a DB connection, so the database can still pause (SPEC section 9).

### DEP-13 · Migration Lambda (5)

- [ ] A Lambda runs the existing DB bootstrap (roles, grants) and then `prisma migrate deploy` as
      `bagcheck_migrator`, with credentials from Secrets Manager.
- [ ] The pipeline invokes it **before** the new API version takes traffic. A failed migration stops
      the deploy.
- [ ] The expand-then-contract rule is documented in `docs/runbooks/` (SPEC section 10).

### DEP-14 · WebStack: CloudFront, WAF, security headers (8) 🔒

- [ ] A private web bucket, served by CloudFront through OAC (SEC-04).
- [ ] SPA routing: unknown paths return `index.html`.
- [ ] Hashed assets get a long cache; `index.html` gets no cache.
- [ ] `/api/*` goes to the HTTP API origin with no caching (P5).
- [ ] A response headers policy sets CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy` and
      `Permissions-Policy: camera=(self)` (SEC-09).
- [ ] The CSP allows the photo bucket domain for presigned URLs.
- [ ] A WAF web ACL in us-east-1 has the managed rule groups and a rate rule of 1,000 requests per
      5 min per IP (SEC-08). Geo-restriction to TH is optional and decided by GC IT.
- [ ] How the web ACL is created depends on DEP-00 (F4):
  - [ ] **Preferred:** GC allows CloudFormation in us-east-1, so a small `Bagcheck-<Env>-Edge` stack
        holds the web ACL (CDK `crossRegionReferences`).
  - [ ] **Otherwise:** a CDK custom resource in the Sydney stack calls the WAF API in us-east-1,
        with a role limited to `wafv2` on `bagcheck-*` web ACLs. Prove first that the SCPs allow
        those calls.
  - [ ] If neither is allowed, Dev ships without WAF for now (rate limiting still on the HTTP API).
        That is a 🔒 security exception, needs Tech Lead sign-off, and blocks Staging and Prod
        until fixed.
- [ ] The production build never contains the dev S3 rewrite (ADR-012). A test checks the built JS.

### DEP-15 · PR pipeline additions (3)

- [ ] The `quality` job runs `cdk synth` for all stages, cdk-nag (zero unsuppressed errors) and the
      infra tests.
- [ ] PRs that change `infra/` get a `cdk diff` against Dev as a comment, via the read-only role.
- [ ] `infra` is added to the required checks only after the job is stable.

### DEP-16 · `deploy-dev.yml` (5)

- [ ] On push to `main`, in the `dev` GitHub Environment:
  1. Build once.
  2. Assume the Dev role.
  3. Run the migration Lambda.
  4. `cdk deploy --all`.
  5. Upload the web build and invalidate `/index.html` only.
  6. Smoke test (`/api/v1/health`, login page loads).
  7. Playwright happy path with `E2E_BASE_URL` (ADR-012).
- [ ] Dev is seeded (DEP-17). The run publishes the Dev URL in the job summary.
- [ ] Each run uses a concurrency group, so two merges never deploy at the same time.
- [ ] **M6 accepted:** this job is green, cdk-nag is clean and DEP-04 is recorded.

### DEP-17 · Accounts and data per environment (3)

- [ ] Dev: the seed script, with a seed password from a Dev-only secret.
- [ ] Staging: synthetic data, plus E2E test users whose password is in a Staging secret.
- [ ] Prod: **no seed.** A one-off pipeline step (using `create-local-user`) creates the first Area
      admin, and the password is changed at first sign-in. Never copy Prod photos or data down
      (SPEC section 13).

### DEP-18 · `release.yml`: Staging, then Prod (8) 🔒

- [ ] A tag `v*` builds once and stores the artefacts (API bundle, web build, synthesized
      templates). Staging and Prod deploy those exact artefacts, never a rebuild.
- [ ] Staging job (`staging` environment, reviewer approval): migrate, deploy, smoke test, E2E.
- [ ] Prod job (`production` environment, reviewer approval after Staging sign-off and CAB, BC-41):
      migrate, deploy, smoke test. No E2E writes to Prod data.
- [ ] The release notes link the PRs, migrations and `cdk diff` included in the tag.

### DEP-19 · Prod canary with rollback (5) 🔒

- [ ] The API Lambda is published behind an alias. CodeDeploy shifts 10% of traffic for 5 minutes,
      then all of it (SPEC section 11).
- [ ] The rollback alarm is API 5xx > 1% or p95 > 1 s. The rollback is tested on Staging by
      deploying a version that fails on purpose.

### DEP-20 · Baseline alarms and logs (3)

- [ ] Log retention: 30 days in Dev and Staging, 90 days in Prod. Logs carry no PII or tokens.
- [ ] Alarms (SPEC section 12) for API 5xx, p95 latency, Lambda throttles and Aurora ACU /
      connections, sent to the SNS topic from DEP-03.
- [ ] None of them opens a DB connection. The dashboard, business metrics, RUM and runbooks stay in M7.

### DEP-21 · Rollback runbook (2)

- [ ] `docs/runbooks/rollback.md` covers moving the Lambda alias back, reverting the web
      (re-upload the previous build), and when a migration blocks a rollback.
- [ ] Rehearsed once on Staging. The time taken is recorded.

### DEP-22 · Real-phone check on Dev (2)

- [ ] The camera, scanner (QR and PDF417), upload and save are tested over HTTPS on Dev with iOS 16+
      Safari and Android 10+ Chrome (spike BC-03).
- [ ] Results go in `docs/progress.md`. Defects become tickets.

## Definition of done (each story)

As in SPEC section 11, plus:

- [ ] `cdk-nag` is clean, and no suppression is added without a reason comment.
- [ ] No account ID, ARN, Region or secret is committed.
- [ ] Anything marked 🔒 was approved before it was applied.
- [ ] Deployed to Dev and smoke-tested (from DEP-16 on).
- [ ] `docs/cost.md` is updated when a billable resource is added.
