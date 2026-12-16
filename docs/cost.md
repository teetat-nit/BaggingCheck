# Cost register

Spec section 9 requires one line per AWS resource with its size and its Pricing Calculator
line. Monthly USD figures come from the BC-55 estimate for ap-southeast-7. Until then this
file lists the planned resources and the rule that keeps each one cheap.
Update it in the same PR as any infra change.

Monthly estimate, budget proposal and growth forecast (serverless, Thailand prices, pilot to all warehouses
and external users):
[cost-estimate.md](cost-estimate.md).
Budget set-up proposal for approval (per-environment AWS Budgets, alerts, change rules):
[budget-proposal.md](budget-proposal.md).

Cost priority: see [ADR-000](adr/000-well-architected-priorities.md) (Cost 40% weight).

| Resource                         | Env         | Size / setting (planned, M6)                                                 | Cost rule                                              | Pricing Calculator line |
| -------------------------------- | ----------- | ---------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------- |
| Aurora PostgreSQL Serverless v2  | Dev/Test    | 1 writer, min 0 / max 2 ACU, auto-pause 5 min, Standard storage, 7 d backups | No compute charge while paused                         | TBD (BC-55)             |
| Aurora PostgreSQL Serverless v2  | Prod        | 1 writer, min 0 / max 4 ACU, auto-pause 60 min, 35 d PITR                    | Raise max ACU only on `ACUUtilization` > 80%           | TBD                     |
| Lambda (API)                     | all         | arm64, 1024 MB (tune), reserved concurrency 50                               | No provisioned concurrency unless cold start SLO fails | TBD                     |
| Lambda (migrate, cleanup)        | all         | arm64, 512 MB, once per deploy / once per day in shift hours                 | Cleanup runs inside shift hours (DB already awake)     | TBD                     |
| API Gateway HTTP API             | all         | JWT authorizer, 50 rps / 100 burst                                           | HTTP API (not REST API) pricing                        | TBD                     |
| S3 photos                        | all         | SSE-KMS, versioning, lifecycle IA 30 d → Glacier IR 180 d                    | Abort MPU 1 d; pending purge daily                     | TBD                     |
| S3 web + CloudFront              | all         | Hashed assets, long cache; invalidate `/index.html` only                     | Photos are NOT served via CloudFront in v1             | TBD                     |
| AWS WAF                          | all         | 1 web ACL, managed rule groups only + 1 rate rule                            | No custom rule sprawl                                  | TBD                     |
| VPC interface endpoints          | Dev/Test    | Secrets Manager, KMS, Logs — **1 AZ**                                        | No NAT gateway                                         | TBD                     |
| VPC interface endpoints          | Prod        | Same, 2 AZ                                                                   | No NAT gateway                                         | TBD                     |
| S3 gateway endpoint              | all         | —                                                                            | Free                                                   | n/a                     |
| KMS CMK                          | all         | 1 key, rotation on                                                           | S3 Bucket Keys to cut KMS request cost                 | TBD                     |
| Secrets Manager                  | all         | DB secrets, 30 d rotation                                                    | One secret per role                                    | TBD                     |
| Secrets Manager (auth key)       | all         | 1 secret: ES256 signing key for local sign-in (ADR-009)                      | Read once per Lambda cold start, cached in memory      | TBD                     |
| CloudWatch Logs / metrics        | all         | 30 d (Dev/Test), 90 d (Prod); EMF metrics                                    | No debug logs in Prod (enforced by config)             | TBD                     |
| Budgets + Cost Anomaly Detection | per account | Alerts at 50/80/100%                                                         | —                                                      | Free tier               |

## Already enforced in code (M0/M1)

- `/health` does not open a DB connection unless `HEALTH_DB_CHECK=true` **and** `?deep=true`.
- Prisma connects lazily; pool `max` defaults to 1; idle connections close after 10 s.
- `LOG_LEVEL=debug` is refused when `NODE_ENV=production`.
- PWA never caches API responses or photos (no device storage, no repeated downloads).
- Sign-in (ADR-009): local access tokens carry roles, so authorising a request needs **no DB
  read**; external IdP identities are cached 5 min per Lambda. scrypt costs ~0.1–0.2 s of
  Lambda CPU per login only. Auth uses no paid identity service (no Cognito MAU charges).
