#!/bin/sh
# One-off load-test seed on ECS (POC only; docs/load-testing.md). Synthetic users and Lots.
# Run by `node tools/poc-deploy.mjs seed-loadtest`, which passes the LOADTEST_* / LT_* sizes.
set -eu
cd /app
# Like seed.ts, the script refuses NODE_ENV=production; the POC holds synthetic data only.
MIGRATOR_DATABASE_URL="$MIGRATOR_PG_URL" NODE_ENV=development pnpm --filter @bagcheck/api db:seed:loadtest
