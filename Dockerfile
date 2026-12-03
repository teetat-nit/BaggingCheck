# syntax=docker/dockerfile:1
# Two targets:
#  - local: the full local stack (docker-compose.yml, profile "full"): one image for the one-shot
#    setup (DB bootstrap, migrate, seed, S3 bucket), the API and the web dev server.
#  - aws:   the POC API + setup task on ECS Fargate (infra/, docs/backlog/poc-aws-deploy-backlog.md).
# Neither is a hardened production image: both keep dev dependencies (the setup task needs the
# Prisma CLI and tsx). Production packaging is M6.
FROM node:24-bookworm-slim AS local

ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/opt/corepack

# Optional extra root CA(s) for a TLS-inspecting office proxy (e.g. Zscaler), shared with the
# emulator image: tools/aws-emulator/certs/*.pem (git-ignored, filled by tools/stack.mjs from
# EXTRA_CA_CERT_FILE). Used only while downloading packages; TLS verification stays on.
COPY tools/aws-emulator/certs/ /tmp/extra-ca/
# openssl: Prisma's migration engine needs it to detect the OpenSSL version (libssl3).
RUN cat /tmp/extra-ca/*.pem > /etc/extra-ca.pem 2>/dev/null || true \
    && rm -rf /tmp/extra-ca \
    && apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && mkdir /app /opt/corepack && chown node:node /app /opt/corepack

USER node
WORKDIR /app

# pnpm itself (the packageManager version) and the dependencies, from the lockfile only,
# so code changes reuse these layers. The pnpm store and its package metadata (read by the
# supply-chain checks) live in BuildKit caches.
COPY --chown=node:node pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,target=/home/node/.pnpm-store,uid=1000,gid=1000 \
    --mount=type=cache,target=/home/node/.cache/pnpm,uid=1000,gid=1000 \
    if [ -s /etc/extra-ca.pem ]; then export NODE_EXTRA_CA_CERTS=/etc/extra-ca.pem; fi \
    && corepack install \
    && pnpm fetch --store-dir /home/node/.pnpm-store

COPY --chown=node:node . .
RUN --mount=type=cache,target=/home/node/.pnpm-store,uid=1000,gid=1000 \
    --mount=type=cache,target=/home/node/.cache/pnpm,uid=1000,gid=1000 \
    if [ -s /etc/extra-ca.pem ]; then export NODE_EXTRA_CA_CERTS=/etc/extra-ca.pem; fi \
    && pnpm install --frozen-lockfile --prefer-offline --store-dir /home/node/.pnpm-store \
    && pnpm db:generate \
    && pnpm --filter @bagcheck/contracts build \
    && pnpm --filter @bagcheck/api build

FROM local AS aws
# The POC API also serves the web app (no CDN yet, ADR-013): build it into the image.
RUN pnpm --filter @bagcheck/web build
# RDS CA bundle, so the API and setup task verify the database certificate (SEC-06, verify-full).
RUN if [ -s /etc/extra-ca.pem ]; then export NODE_EXTRA_CA_CERTS=/etc/extra-ca.pem; fi \
    && node -e "fetch('https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem').then(async (r) => { if (!r.ok) throw new Error('RDS CA bundle: HTTP ' + r.status); require('node:fs').writeFileSync('/app/rds-ca.pem', await r.text()); })"
ENV NODE_ENV=production \
    DB_SSL_MODE=verify-full \
    DB_SSL_CA_PATH=/app/rds-ca.pem \
    WEB_DIST_DIR=/app/apps/web/dist
WORKDIR /app/apps/api
ENTRYPOINT ["sh", "/app/infra/docker/entrypoint.sh"]
CMD ["node", "dist/src/main.js"]
