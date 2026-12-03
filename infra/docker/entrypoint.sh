#!/bin/sh
# Container entry point on ECS (Dockerfile target "aws"). ECS injects each DB password from
# Secrets Manager as its own variable; this builds the connection URLs from them at runtime, so
# no URL with a password is ever stored in a task definition or template.
# Generated passwords contain no URL-special characters (infra: excludePunctuation).
set -eu

: "${DB_HOST:?DB_HOST is required}"
DB_PORT="${DB_PORT:-5432}"
CA="${DB_SSL_CA_PATH:-/app/rds-ca.pem}"
# node-postgres style (pg / PrismaPg adapter): verify the certificate and host name.
PG_TLS="sslmode=verify-full&sslrootcert=${CA}"
# Prisma schema engine style (prisma migrate): sslcert = the CA file, strict verification.
# It reads only the first certificate of that file, so with DB_SSL_CA_SUBJECT set it gets a
# file holding just the matching root CA from the bundle (the instance's pinned CA).
PRISMA_CA="${CA}"
if [ -n "${DB_SSL_CA_SUBJECT:-}" ]; then
  PRISMA_CA="$(mktemp --suffix=.pem)"
  split_dir="$(mktemp -d)"
  awk -v d="${split_dir}" '/BEGIN CERTIFICATE/{n++} n{print > (d "/" n ".pem")}' "${CA}"
  for f in "${split_dir}"/*.pem; do
    if openssl x509 -in "$f" -noout -subject -nameopt RFC2253 | grep -qF "CN=${DB_SSL_CA_SUBJECT},"; then
      cat "$f" >> "${PRISMA_CA}"
    fi
  done
  rm -rf "${split_dir}"
  if [ ! -s "${PRISMA_CA}" ]; then
    echo "No certificate with CN=${DB_SSL_CA_SUBJECT} in ${CA}" >&2
    exit 1
  fi
fi
PRISMA_TLS="sslmode=require&sslcert=${PRISMA_CA}&sslaccept=strict"

if [ -n "${DB_API_PASSWORD:-}" ]; then
  # The API sets TLS itself from DB_SSL_MODE / DB_SSL_CA_PATH, so no TLS parameters here.
  export DATABASE_URL="postgresql://bagcheck_api:${DB_API_PASSWORD}@${DB_HOST}:${DB_PORT}/bagcheck"
fi
if [ -n "${DB_MIGRATOR_PASSWORD:-}" ]; then
  export MIGRATOR_PG_URL="postgresql://bagcheck_migrator:${DB_MIGRATOR_PASSWORD}@${DB_HOST}:${DB_PORT}/bagcheck?${PG_TLS}"
  export MIGRATOR_PRISMA_URL="postgresql://bagcheck_migrator:${DB_MIGRATOR_PASSWORD}@${DB_HOST}:${DB_PORT}/bagcheck?${PRISMA_TLS}"
fi
if [ -n "${DB_ADMIN_PASSWORD:-}" ]; then
  export ADMIN_DATABASE_URL="postgresql://${DB_ADMIN_USER}:${DB_ADMIN_PASSWORD}@${DB_HOST}:${DB_PORT}/postgres?${PG_TLS}"
fi

exec "$@"
