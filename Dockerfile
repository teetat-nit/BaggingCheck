# syntax=docker/dockerfile:1
# Local full stack image (docker-compose.yml, profile "full"): one image for the one-shot
# setup (DB bootstrap, migrate, seed, S3 bucket), the API and the web dev server.
# NOT a production image: it keeps dev dependencies and runs Vite's dev server, which the
# dev-only S3 upload proxy needs (ADR-012). Production packaging is M6.
FROM node:24-bookworm-slim

ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/opt/corepack

# Optional extra root CA(s) for a TLS-inspecting office proxy (e.g. Zscaler), shared with the
# emulator image: tools/aws-emulator/certs/*.pem (git-ignored, filled by tools/stack.mjs from
# EXTRA_CA_CERT_FILE). Used only while downloading packages; TLS verification stays on.
COPY tools/aws-emulator/certs/ /tmp/extra-ca/
RUN cat /tmp/extra-ca/*.pem > /etc/extra-ca.pem 2>/dev/null || true \
    && rm -rf /tmp/extra-ca \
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
