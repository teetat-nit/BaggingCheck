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
docker compose up -d                       # PostgreSQL 16
pnpm emulator:up                           # S3 (AWS Emulator, ADR-011); then:
source ~/.aws/emulator/9297.env            #   endpoint + credentials for this shell
cp apps/api/.env.example apps/api/.env     # local-only credentials
pnpm db:setup                              # roles + database, migrations, seed data
pnpm s3:setup                              # photo bucket (after every emulator:up)
pnpm dev                                   # API http://localhost:3000, web http://localhost:5173
```

- API docs (non-prod only): http://localhost:3000/api/docs
- Health: http://localhost:3000/api/v1/health

### Or: the whole stack in Docker, one build + one run

Needs only Docker and Node (no `pnpm install` or `.env` needed); works from cmd, PowerShell
and bash.

```sh
pnpm stack:up        # or: node tools/stack.mjs up
pnpm stack:logs      # follow logs
pnpm stack:down      # stop (DB data kept; S3 photos are dropped, the emulator keeps state in memory)
```

Behind Zscaler (office network), point `EXTRA_CA_CERT_FILE` at its root CA first:

```powershell
$env:EXTRA_CA_CERT_FILE = "$HOME\certs\zscaler-root.pem"; pnpm stack:up     # PowerShell
```

```bat
set EXTRA_CA_CERT_FILE=%USERPROFILE%\certs\zscaler-root.pem
pnpm stack:up
```

(bash: `EXTRA_CA_CERT_FILE=$HOME/certs/zscaler-root.pem pnpm stack:up`)

It builds and starts PostgreSQL 16, AWS Emulator, a one-shot setup (roles + database,
migrations, seed, photo bucket), the API on http://localhost:3000 and the web app on
http://localhost:5173, then waits until all are healthy. Sign in as `sb.operator` /
`BagCheck-dev-2026`. These are separate containers in one Compose file (profile `full`), not
one container, so each restarts, logs and health-checks on its own. The images are for local
use only: no hot reload (rebuild with `pnpm stack:up` after a change), and it uses the same
ports as `pnpm dev`, so run one or the other. `docker compose up -d` without the profile still
starts PostgreSQL only.

## AWS POC (ADR-013)

A proof of concept in the current AWS account (Sydney), inside the Happy Path setup: the API on
its ECS cluster and load balancer, plus BagCheck's own API Gateway entry, RDS PostgreSQL (micro), S3, KMS
and secrets. Synthetic data only. Needs the AWS CLI signed in (`aws login`), Docker and Node.

```sh
pnpm poc:diff        # read-only preview of what a deploy would change
pnpm poc:deploy      # bootstrap (once), build, deploy, DB setup, smoke test; prints the URL
pnpm poc:setup       # re-run only the DB setup task (bootstrap, migrations, seed)
pnpm poc:start       # start the database and API now (outside office hours)
pnpm poc:stop        # stop them now
pnpm poc:status      # read-only: is it running?
pnpm poc:destroy     # remove the BagCheck POC (Happy Path is left as it was)
```

**Office hours:** AWS starts the POC Monday to Friday at 08:00 Thailand time (ready at about
08:15) and stops it every day at 17:00 (EventBridge Scheduler, no PC needed). Change the hours or
start days under `officeHours` in `infra/cdk.json`, then deploy. After a manual start or a deploy
in the evening, it runs until the next 17:00 unless you run `pnpm poc:stop`.

Behind Zscaler, set `EXTRA_CA_CERT_FILE` first, as for `pnpm stack:up`. Sign in as
`sb.operator`; `pnpm poc:deploy` prints the command that reads the seed password from Secrets
Manager. Plan and exceptions: [docs/backlog/poc-aws-deploy-backlog.md](docs/backlog/poc-aws-deploy-backlog.md).

## Local S3 (AWS Emulator)

Photos go straight from the phone to S3 on presigned URLs. Locally that S3 is
[AWS Emulator](https://github.com/aws/aws-emulator) in Docker ([ADR-011](docs/adr/011-local-s3-aws-emulator.md)):

- `pnpm emulator:up` builds and starts it on `127.0.0.1:9297` (telemetry off) and writes
  `~/.aws/emulator/9297.env`. `pnpm emulator:down` stops it; all state is dropped.
- **On the office network** (Zscaler TLS inspection) the image build needs the company root CA:
  `EXTRA_CA_CERT_FILE=/path/to/zscaler-root.pem pnpm emulator:up`. Export "Zscaler Root CA" once
  from Windows (Certificates → Trusted Root → Export, Base-64). Never disable TLS checks.
- Run tests or the API in a shell that has sourced the env file; it unsets any real AWS keys.
- `pnpm s3:setup` creates the photo bucket (state is in memory, so after every `emulator:up`).
- Browser uploads in `pnpm dev` go to `/__s3` on the Vite server, which forwards them to the
  emulator unchanged (it fails CORS preflights; [ADR-012](docs/adr/012-operator-app-delivery.md)).
  Start `pnpm dev` from the shell that sourced the env file.

## Operator app (M4)

Sign in as `sb.operator`, then scan a Lot QR/PDF417 code or type its Lot No., take photos with
the in-app camera, and save. The camera and `crypto.subtle` need a secure context: use
`http://localhost:5173` on the PC. A phone needs HTTPS (the Dev environment in M6). Photos stay in
memory only and are cleared after save or when you leave the Lot (PDPA).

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

| Command                 | What it checks                                                                   |
| ----------------------- | -------------------------------------------------------------------------------- |
| `pnpm lint`             | ESLint strict type-checked, 0 warnings                                           |
| `pnpm format:check`     | Prettier                                                                         |
| `pnpm typecheck`        | `tsc --noEmit` in every package                                                  |
| `pnpm test`             | Unit tests + coverage thresholds (api ≥ 70%, web ≥ 60%)                          |
| `pnpm test:integration` | PostgreSQL 16 + migrations + RLS, and real S3 behaviour on AWS Emulator (Docker) |
| `pnpm test:e2e`         | Playwright happy path: mobile viewport, fake camera, real API + DB + emulator    |
| `pnpm build`            | API + web build, web initial JS ≤ 250 KB gzip                                    |

`pnpm test:e2e` needs the local stack (PostgreSQL, `pnpm db:setup`, emulator + `s3:setup`, env
file sourced) and Chromium once: `pnpm --filter @bagcheck/e2e exec playwright install chromium`.
It reuses a running `pnpm dev`, otherwise it starts the API and web itself.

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
