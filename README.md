# BagCheck

Bagging evidence photos per Lot No., versioned and auditable, separated by production Area.
It replaces sending photos through LINE. Built on AWS serverless: a React PWA, a NestJS API on
Lambda, Aurora PostgreSQL Serverless v2 and S3.

- Spec: [docs/SPEC.md](docs/SPEC.md) · Decisions: [docs/adr/](docs/adr/) ·
  Progress: [docs/progress.md](docs/progress.md) · Cost: [docs/cost.md](docs/cost.md)

## Prerequisites

- Node.js 24 LTS (`nvm use`), pnpm 12 (`corepack enable`)
- Docker (Docker Desktop or Rancher Desktop) for the local database and integration tests

## Getting started

```sh
pnpm install
docker compose up -d
cp apps/api/.env.example apps/api/.env     # local-only credentials
pnpm db:setup                              # roles + database, migrations, seed data
pnpm dev                                   # API http://localhost:3000, web http://localhost:5173
```

- API docs (non-prod only): http://localhost:3000/api/docs
- Health: http://localhost:3000/api/v1/health

## Signing in

BagCheck starts with its own username/password sign-in. Microsoft 365 (Entra ID) can be added
later by configuration plus one web client class; see
[ADR-009](docs/adr/009-local-login-pluggable-identity.md).

**Local seed logins** (password = `SEED_LOCAL_PASSWORD` from `apps/api/.env`):

| Username                                                   | App role   | Area access           |
| ---------------------------------------------------------- | ---------- | --------------------- |
| `sb.operator`, `bb.operator`, `gr.operator`, `rp.operator` | Operator   | own Area (operator)   |
| `sb.supervisor`, `bb.supervisor`, …                        | Supervisor | own Area (supervisor) |
| `sb.areaadmin`, `bb.areaadmin`, …                          | AreaAdmin  | own Area (area admin) |
| `qa.cs`                                                    | QaCs       | all Areas, read-only  |

**Real accounts** (until the Admin screens in M5): creates the user with a one-time password
that must be changed at first sign-in.

```sh
pnpm --filter @bagcheck/api user:create -- --username emp10234 --name "Somchai P." \
  --role Operator --area SB:operator
```

In AWS, set `AUTH_LOCAL_SIGNING_KEY` from Secrets Manager (`pnpm --filter @bagcheck/api auth:keygen`
prints a new one). The API refuses to start in production without it.

## Quality gates

| Command                 | What it checks                                                      |
| ----------------------- | ------------------------------------------------------------------- |
| `pnpm lint`             | ESLint strict type-checked, 0 warnings                              |
| `pnpm format:check`     | Prettier                                                            |
| `pnpm typecheck`        | `tsc --noEmit` in every package                                     |
| `pnpm test`             | Unit tests + coverage thresholds (api ≥ 70%, web ≥ 60%)             |
| `pnpm test:integration` | PostgreSQL 16 + real migrations: DB roles, RLS, invariants (Docker) |
| `pnpm build`            | API + web build, web initial JS ≤ 250 KB gzip                       |

To run integration tests against an existing disposable PostgreSQL 16 instead of
Testcontainers, set `TEST_ADMIN_DATABASE_URL` to a superuser URL. The tests create and drop
their own database.

## Database roles

| Role                | Used by                    | Can                                                          |
| ------------------- | -------------------------- | ------------------------------------------------------------ |
| `bagcheck_migrator` | migrations, seed           | Owns the schema                                              |
| `bagcheck_api`      | the API at runtime         | Column-level INSERT/UPDATE, no UPDATE/DELETE on history, RLS |
| `bagcheck_readonly` | reporting / Fabric (later) | SELECT only                                                  |

See [ADR-008](docs/adr/008-data-layer-enforcement.md) for what the database enforces by itself.
