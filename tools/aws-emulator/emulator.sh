#!/usr/bin/env bash
# Start/stop AWS Emulator in Docker for BagCheck's S3 tests and local dev (ADR-011).
#   tools/aws-emulator/emulator.sh up     # build (latest package), start, wait, write env file
#   tools/aws-emulator/emulator.sh down   # stop (all state is dropped)
# Behind a TLS-inspecting proxy (e.g. Zscaler): EXTRA_CA_CERT_FILE=corp-root.pem ... up
# Then: source "$HOME/.aws/emulator/9297.env" in the shell that runs tests or the API.
#
# Safety (from the emulator docs): published on 127.0.0.1 only, minimal container rights,
# telemetry OFF, and the env file unsets any real AWS credentials so nothing reaches AWS.
set -euo pipefail

PORT="${AWS_EMULATOR_PORT:-9297}"
NAME="aws-emulator-$PORT"
DIR="$HOME/.aws/emulator/$PORT"
ENV_FILE="$HOME/.aws/emulator/$PORT.env"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Paths as native programs (docker, curl, node) need them. On Git Bash for Windows, turn off
# its automatic path rewriting (it mangles the container-side paths) and convert ourselves.
HOST_DIR="$DIR"     # for docker -v (C:\... on Windows)
NATIVE_DIR="$DIR"   # for curl/node/AWS SDK (C:/... on Windows)
HOST_HERE="$HERE"
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    export MSYS_NO_PATHCONV=1
    HOST_DIR="$(cygpath -w "$DIR")"
    NATIVE_DIR="$(cygpath -m "$DIR")"
    HOST_HERE="$(cygpath -w "$HERE")"
    ;;
esac

healthy() {
  [ -f "$DIR/ca.pem" ] &&
    curl -sf --cacert "$NATIVE_DIR/ca.pem" "https://127.0.0.1:$PORT/__admin/health" >/dev/null
}

up() {
  mkdir -p "$DIR" # before docker run, or Docker creates it owned by root
  # Office networks behind TLS inspection: EXTRA_CA_CERT_FILE=/path/to/corp-root.pem
  rm -f "$HERE"/certs/*.pem
  if [ -n "${EXTRA_CA_CERT_FILE:-}" ]; then cp "$EXTRA_CA_CERT_FILE" "$HERE/certs/extra-ca.pem"; fi
  docker build --pull --no-cache -q -t aws-emulator "$HOST_HERE" >/dev/null
  docker network create aws-emulator >/dev/null 2>&1 || true

  local extra_args=()
  local copy_out=false
  if [ "$(uname -s)" = "Linux" ]; then
    # Documented setup: the run's files land on the host through a bind mount.
    extra_args=(--user "$(id -u):$(id -g)" -v "$HOST_DIR:/home/emulator/.aws/emulator/$PORT")
  else
    # Docker Desktop (Windows/macOS) shares host folders in a way that refuses the permission
    # changes the emulator makes on its credential files ("Operation not permitted"). Give it
    # a private in-memory folder instead, and copy its 3 connection files out.
    extra_args=(--tmpfs "/home/emulator/.aws:rw,size=8m,uid=1000,gid=1000,mode=0700")
    copy_out=true
  fi
  docker run -d --rm --name "$NAME" --network aws-emulator \
    --cap-drop ALL --security-opt no-new-privileges --read-only \
    "${extra_args[@]}" \
    -e EMULATOR_TELEMETRY=off \
    -p "127.0.0.1:$PORT:$PORT" \
    aws-emulator -p "$PORT" --idle-timeout 3600 >/dev/null

  for _ in $(seq 60); do
    if $copy_out; then
      # docker cp cannot read tmpfs mounts; docker exec can.
      for f in config emulator_credentials ca.pem; do
        if docker exec "$NAME" cat "/home/emulator/.aws/emulator/$PORT/$f" >"$DIR/$f.tmp" 2>/dev/null; then
          mv "$DIR/$f.tmp" "$DIR/$f"
        else
          rm -f "$DIR/$f.tmp"
        fi
      done
    fi
    if healthy; then break; fi
    sleep 1
  done
  if $copy_out; then chmod 600 "$DIR/emulator_credentials" 2>/dev/null || true; fi
  healthy || {
    echo "AWS Emulator did not become healthy"
    docker logs "$NAME" || true
    exit 1
  }

  cat >"$ENV_FILE" <<ENVEOF
export AWS_ENDPOINT_URL=https://127.0.0.1:$PORT
export AWS_SHARED_CREDENTIALS_FILE=$NATIVE_DIR/emulator_credentials
export AWS_CONFIG_FILE=$NATIVE_DIR/config
export AWS_EC2_METADATA_DISABLED=true
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION=us-east-1
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE \\
  AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN AWS_ROLE_SESSION_NAME AWS_CONTAINER_CREDENTIALS_RELATIVE_URI \\
  AWS_CONTAINER_CREDENTIALS_FULL_URI AWS_CONTAINER_AUTHORIZATION_TOKEN
export AWS_CA_BUNDLE=$NATIVE_DIR/ca.pem
export NODE_EXTRA_CA_CERTS=$NATIVE_DIR/ca.pem
export S3_FORCE_PATH_STYLE=true
ENVEOF
  echo "AWS Emulator up on https://127.0.0.1:$PORT (telemetry off). Env: $ENV_FILE"
}

down() {
  docker stop "$NAME" >/dev/null 2>&1 || true
  echo "AWS Emulator stopped (state dropped)."
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *)
    echo "usage: $0 up|down" >&2
    exit 2
    ;;
esac
