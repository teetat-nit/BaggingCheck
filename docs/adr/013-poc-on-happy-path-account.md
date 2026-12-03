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

- Organization SCPs allow most actions in **ap-southeast-2 (Sydney)** only.
- ap-southeast-7 is not enabled, and CloudFormation in us-east-1 is denied.
- The Happy Path load balancer has an HTTP listener only.
- A GitHub OIDC provider exists.
- Aurora PostgreSQL 16 Serverless v2 with min 0 ACU is offered in Sydney.

## Decision

One POC environment, stack `Bagcheck-Poc` (`infra/`), deployed with `pnpm poc:deploy`:

| Part             | POC choice                                                                                                                                                              | SPEC target                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Account / Region | Current account, ap-southeast-2                                                                                                                                         | 3 accounts, ap-southeast-7      |
| Network          | Happy Path VPC and NAT. BagCheck adds two isolated DB subnets and its own security groups.                                                                              | Own VPC per environment, no NAT |
| API runtime      | Fargate service on the Happy Path cluster                                                                                                                               | Lambda (D2, decided in BC-72)   |
| Entry            | CloudFront (HTTPS) for the web app (S3 + OAC). `/api/*` goes to the Happy Path load balancer, routed to BagCheck by a secret origin header (listener rule priority 10). | CloudFront + HTTP API           |
| Database         | Aurora PostgreSQL 16 Serverless v2, min 0 / max 2 ACU, auto-pause after 5 min, KMS                                                                                      | Same                            |
| Data             | Synthetic seed only; photos expire after 30 days; everything `DESTROY`                                                                                                  | Real data, `RETAIN` in Prod     |
| Pipeline         | `pnpm poc:deploy` from a developer machine                                                                                                                              | GitHub Actions through OIDC     |

The Happy Path stacks are never modified. BagCheck only references their resources. Outside its
own resources, it adds:

- one listener rule;
- one egress rule on the load balancer's security group (to BagCheck's port 3000);
- two subnets in the VPC.

Account-specific IDs are read from AWS at deploy time and are never committed.

### Security controls kept

- KMS encryption for the database, photos and secrets.
- Generated secrets, injected by ECS. DB URLs are built in the container at runtime.
- TLS `verify-full` to Aurora.
- Private, TLS-only photo bucket.
- Least-privilege task roles (`photos/*` only).
- Security headers: CSP, HSTS, `Permissions-Policy: camera=(self)`.
- Sign-in key in Secrets Manager.
- `NODE_ENV=production` checks in the API.

### Accepted POC exceptions

1. **CloudFront to load balancer is plain HTTP** (no domain or certificate for a TLS listener).
   Phones always use HTTPS to CloudFront. Before real data: a TLS listener with a certificate,
   or the SPEC design (HTTP API).
2. **No WAF (SEC-08):** the SCPs block CloudFormation in us-east-1.
3. **No CloudTrail trail of our own (SEC-13):** the account's 90-day event history only.
4. **Shared account and network with another project:** larger blast radius. Acceptable with
   synthetic data only.
5. **Cross-border data (PDPA):** Sydney. Hence synthetic data only.

## Consequences

- BagCheck can be shown on real phones over HTTPS now. Removing it is `pnpm poc:destroy` (after
  asking), which leaves Happy Path as it was.
- The Fargate task runs 24/7 (about USD 30–40/month). Aurora bills only while active.
- A Happy Path redeploy that replaces its load balancer, listener or security group would drop
  BagCheck's rule. Redeploying BagCheck adds it back.
- The full plan ([deploy-pipeline-backlog.md](../backlog/deploy-pipeline-backlog.md)) still applies
  before any real data.
