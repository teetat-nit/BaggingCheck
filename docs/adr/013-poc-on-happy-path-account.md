# ADR-013: POC on the current AWS account, inside the Happy Path setup

- Status: Accepted (POC only)
- Date: 2026-12-03
- Deciders: Tech Lead (@Teetat)
- Amends for the POC only: SPEC section 2 (Region, Lambda), section 7 (SEC-08, SEC-13), section 10
  (accounts, environments, stacks), section 11 (release pipeline)
- Backlog: [docs/backlog/poc-aws-deploy-backlog.md](../backlog/poc-aws-deploy-backlog.md)

## Context

The Tech Lead wants BagCheck running on AWS now, as a proof of concept, in the account they already
sign in to, and inside the existing "Happy Path" setup in that account (another project's ECS
cluster, VPC with a NAT gateway, and internet-facing load balancer).

A read-only check of the account (2026-12-03) found:

- CloudFront refuses new distributions until AWS Support verifies the account (found at the
  first deploy).

- Organization SCPs allow most actions in **ap-southeast-2 (Sydney)** only.
- ap-southeast-7 is not enabled, and CloudFormation in us-east-1 is denied.
- The Happy Path load balancer has an HTTP listener only.
- A GitHub OIDC provider exists.
- The account is on the AWS free plan: Aurora refuses new clusters without
  `WithExpressConfiguration`, which CloudFormation does not support (found at the second deploy).
  RDS for PostgreSQL 16.16 on db.t4g.micro is offered in Sydney.

## Decision

One POC environment, stack `Bagcheck-Poc` (`infra/`), deployed with `pnpm poc:deploy`:

| Part             | POC choice                                                                                                                                                                                                                                                               | SPEC target                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| Account / Region | Current account, ap-southeast-2                                                                                                                                                                                                                                          | 3 accounts, ap-southeast-7      |
| Network          | Happy Path VPC and NAT. BagCheck adds two isolated DB subnets and its own security groups.                                                                                                                                                                               | Own VPC per environment, no NAT |
| API runtime      | Fargate service on the Happy Path cluster                                                                                                                                                                                                                                | Lambda (D2, decided in BC-72)   |
| Entry            | API Gateway HTTP API (HTTPS, default `execute-api` address, 50 rps / burst 100). It forwards every request to the Happy Path load balancer with a secret routing header (listener rule priority 10). The API container also serves the web app and its security headers. | CloudFront + WAF + HTTP API     |
| Database         | RDS for PostgreSQL 16.16, db.t4g.micro, 20 GB gp2, single AZ, 1-day backups, KMS                                                                                                                                                                                         | Aurora Serverless v2            |
| Data             | Synthetic seed only; photos expire after 30 days; everything `DESTROY`                                                                                                                                                                                                   | Real data, `RETAIN` in Prod     |
| Pipeline         | `pnpm poc:deploy` from a developer machine                                                                                                                                                                                                                               | GitHub Actions through OIDC     |

The Happy Path stacks are never modified. BagCheck only references their resources. Outside its
own resources, it adds:

- one listener rule;
- one egress rule on the load balancer's security group (to BagCheck's port 3000);
- two subnets in the VPC.

Account-specific IDs are read from AWS at deploy time and are never committed.

### Security controls kept

- KMS encryption for the database, photos and secrets.
- Generated secrets, injected by ECS. DB URLs are built in the container at runtime.
- TLS `verify-full` to the database.
- Private, TLS-only photo bucket.
- Least-privilege task roles (`photos/*` only).
- Security headers: CSP, HSTS, `Permissions-Policy: camera=(self)`.
- Sign-in key in Secrets Manager.
- `NODE_ENV=production` checks in the API.

### Accepted POC exceptions

1. **API Gateway to load balancer is plain HTTP** (no domain or certificate for a TLS listener).
   Phones always use HTTPS to API Gateway. Before real data: a TLS listener with a certificate,
   or the SPEC design (HTTP API).
2. **No CDN and no WAF (SEC-08):** CloudFront needs account verification, and the SCPs block
   CloudFormation in us-east-1. API Gateway throttling is the only rate limit. The API serves the
   web files and sets the SEC-09 headers itself (`WEB_DIST_DIR`, `src/common/http/web-hosting.ts`).
   Once AWS verifies the account, CloudFront can come back in front.
3. **No CloudTrail trail of our own (SEC-13):** the account's 90-day event history only.
4. **Shared account and network with another project:** larger blast radius. Acceptable with
   synthetic data only.
5. **Cross-border data (PDPA):** Sydney. Hence synthetic data only.

## Consequences

- BagCheck can be shown on real phones over HTTPS now. Removing it is `pnpm poc:destroy` (after
  asking), which leaves Happy Path as it was.
- The Fargate task and the database run from 08:00 to 17:00 Thailand time, Monday to Friday (added
  2026-12-09). Four EventBridge Scheduler schedules call ECS and RDS directly
  (`infra/lib/office-hours.ts`); their roles may touch only BagCheck's service and database. That
  cuts the running hours from 168 to about 45 a week (24/7 was about USD 30–40/month for Fargate).
  Outside those hours the URL answers 503. Storage, KMS and secrets still bill, and the Happy Path
  NAT gateway and load balancer are not touched. The daily backup runs at midday, as a
  stopped database gets none. `pnpm poc:start` / `poc:stop` override by hand.
- A Happy Path redeploy that replaces its load balancer, listener or security group would drop
  BagCheck's rule. Redeploying BagCheck adds it back.
- The full plan ([deploy-pipeline-backlog.md](../backlog/deploy-pipeline-backlog.md)) still applies
  before any real data.
