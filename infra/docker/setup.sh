#!/bin/sh
# One-off setup task on ECS (POC): DB roles + database, migrations, then synthetic seed data.
# Run by tools/poc-deploy.mjs after each deploy. Idempotent. Never seeds real data.
set -eu
cd /app

echo "1/3 bootstrap roles + database"
MIGRATOR_DATABASE_URL="$MIGRATOR_PG_URL" NODE_ENV=production pnpm db:bootstrap

echo "2/3 migrations (as bagcheck_migrator)"
MIGRATOR_DATABASE_URL="$MIGRATOR_PRISMA_URL" pnpm db:migrate

echo "3/3 synthetic seed data (POC only)"
# The seed script refuses NODE_ENV=production by design; the POC holds synthetic data only.
MIGRATOR_DATABASE_URL="$MIGRATOR_PG_URL" NODE_ENV=development pnpm db:seed

echo "setup done"
