#!/usr/bin/env bash
# Build and run the whole local stack in Docker with one command (docker-compose.yml,
# profile "full"): PostgreSQL, AWS Emulator, DB + bucket setup, API, web.
#   tools/stack.sh up     # build, start, wait until healthy  ->  http://localhost:5173
#   tools/stack.sh down   # stop and remove containers (DB data kept; emulator state dropped)
#   tools/stack.sh logs   # follow logs
# Behind a TLS-inspecting proxy (e.g. Zscaler): EXTRA_CA_CERT_FILE=corp-root.pem ... up
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERTS="$ROOT/tools/aws-emulator/certs"
COMPOSE=(docker compose -f "$ROOT/docker-compose.yml" --profile full)

up() {
  # Both images read extra root CAs from here (git-ignored). Trust is added, never removed.
  rm -f "$CERTS"/*.pem
  if [ -n "${EXTRA_CA_CERT_FILE:-}" ]; then cp "$EXTRA_CA_CERT_FILE" "$CERTS/extra-ca.pem"; fi
  "${COMPOSE[@]}" up --build --detach --wait --wait-timeout 600 || {
    "${COMPOSE[@]}" logs --tail 50 setup api web emulator || true
    exit 1
  }
  echo "BagCheck is up: http://localhost:5173  (API http://localhost:3000/api/v1/health)"
  echo "Sign in as sb.operator / BagCheck-dev-2026 (local seed). Stop: pnpm stack:down"
}

case "${1:-}" in
  up) up ;;
  down) "${COMPOSE[@]}" down ;;
  logs) "${COMPOSE[@]}" logs -f ;;
  *)
    echo "usage: $0 up|down|logs" >&2
    exit 2
    ;;
esac
