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
