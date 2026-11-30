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

docker run -d --name "$name" -p "${port}:8091" -v "${volume}:/data" "$image" >/dev/null
wait_healthy

uid="$(docker exec "$name" id -u)"
[ "$uid" != "0" ] && echo "ok: runs as uid $uid, not root" || { echo "FAIL: running as root"; exit 1; }

docker exec "$name" node apps/catalog/src/main.ts create-admin smoke | grep -q 'Created maintainer' \
  && echo "ok: create-admin (argon2 works in the image)" || { echo "FAIL: create-admin (argon2 works in the image)"; exit 1; }

docker exec "$name" sh -c 'printf "category,catalog_number,name,scale,road_name,road_number\nrolling_stock,50005840,Cylindrical covered hopper,N,CN,378211\n" > /tmp/smoke.csv'
docker exec "$name" node apps/catalog/src/main.ts upload /tmp/smoke.csv --maker Atlas --licence CC0-1.0 --permission "smoke test" --apply \
  | grep -q 'Applied: 1 added' && echo "ok: upload from the command line" || { echo "FAIL: upload from the command line"; exit 1; }

curl -fsS "$base/api/v1/products?catalog=5840" | grep -q '"roadNumber":"378211"' && echo "ok: search API" || { echo "FAIL: search API"; exit 1; }
curl -fsS "$base/admin/login" | grep -q 'Catalog admin' && echo "ok: admin sign-in page" || { echo "FAIL: admin sign-in page"; exit 1; }
docker exec "$name" node apps/catalog/src/main.ts export | grep -q 'Exported 1 products' && echo "ok: export" || { echo "FAIL: export"; exit 1; }
curl -fsS "$base/exports/v1/manifest.json" | grep -q '"products": 1' && echo "ok: export served" || { echo "FAIL: export served"; exit 1; }

docker restart "$name" >/dev/null
wait_healthy
curl -fsS "$base/healthz" | grep -q '"products":1' && echo "ok: data survived a restart" || { echo "FAIL: data survived a restart"; exit 1; }

echo "image size: $(docker image inspect -f '{{.Size}}' "$image" | awk '{printf "%.0f MB", $1/1000/1000}')"
echo "PASS"
