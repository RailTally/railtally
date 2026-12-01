#!/usr/bin/env bash
# Smoke-tests a catalog image (docs/community-catalog.md): health check, non-root, an admin
# account and an upload from the command line, the search API, the admin sign-in page, the
# export, and data surviving a restart.
#
#   bash scripts/docker-smoke-catalog.sh <image>
set -euo pipefail

image="${1:?usage: docker-smoke-catalog.sh <image>}"
name="catalog-smoke-$$"
volume="catalog-smoke-data-$$"
port="${SMOKE_PORT:-18091}"
base="http://127.0.0.1:${port}"

cleanup() {
  echo "--- container logs ---"
  docker logs "$name" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT

wait_healthy() {
  local status=""
  for _ in $(seq 1 60); do
    if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != "true" ]; then
      echo "FAIL: container stopped"; return 1
    fi
    status="$(docker inspect -f '{{.State.Health.Status}}' "$name")"
    [ "$status" = "healthy" ] && { echo "ok: container healthy"; return 0; }
    sleep 2
  done
  echo "FAIL: not healthy after 120s (status: $status)"; return 1
}

# Runs a command and checks that its output contains a fixed string. The output is captured
# whole first: `command | grep -q` under pipefail fails at random when grep exits on the first
# match while the command is still writing (it gets a broken pipe and exits non-zero).
expect() {
  local label="$1" pattern="$2" out
  shift 2
  if out="$("$@" 2>&1)" && grep -qF -- "$pattern" <<<"$out"; then
    echo "ok: $label"
  else
    echo "FAIL: $label"
    printf '%s\n' "$out" | tail -n 20
    exit 1
  fi
}

docker run -d --name "$name" -p "${port}:8091" -v "${volume}:/data" "$image" >/dev/null
wait_healthy

uid="$(docker exec "$name" id -u)"
[ "$uid" != "0" ] && echo "ok: runs as uid $uid, not root" || { echo "FAIL: running as root"; exit 1; }

expect "create-admin (argon2 works in the image)" 'Created maintainer' \
  docker exec "$name" node apps/catalog/src/main.ts create-admin smoke

docker exec "$name" sh -c 'printf "category,catalog_number,name,scale,road_name,road_number\nrolling_stock,50005840,Cylindrical covered hopper,N,CN,378211\n" > /tmp/smoke.csv'
expect "upload from the command line" 'Applied: 1 added' \
  docker exec "$name" node apps/catalog/src/main.ts upload /tmp/smoke.csv --maker Atlas --licence CC0-1.0 --permission "smoke test" --apply

expect "search API" '"roadNumber":"378211"' curl -fsS "$base/api/v1/products?catalog=5840"
expect "admin sign-in page" 'Catalog admin' curl -fsS "$base/admin/login"
expect "export" 'Exported 1 products' docker exec "$name" node apps/catalog/src/main.ts export
expect "export served" '"products": 1' curl -fsS "$base/exports/v1/manifest.json"

docker restart "$name" >/dev/null
wait_healthy
expect "data survived a restart" '"products":1' curl -fsS "$base/healthz"

echo "image size: $(docker image inspect -f '{{.Size}}' "$image" | awk '{printf "%.0f MB", $1/1000/1000}')"
echo "PASS"
