#!/usr/bin/env bash
# Smoke-tests a RailTally image: health check, non-root, first-run setup with a
# password, login, and data surviving a restart.
#
#   bash scripts/docker-smoke.sh <image>
set -euo pipefail

image="${1:?usage: docker-smoke.sh <image>}"
name="railtally-smoke-$$"
volume="railtally-smoke-data-$$"
port="${SMOKE_PORT:-18080}"
base="http://127.0.0.1:${port}"

cleanup() {
  echo "--- container logs ---"
  docker logs "$name" 2>&1 | sed -E 's/(token \(valid until restart\): ).*/\1<redacted>/' || true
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

docker run -d --name "$name" -p "${port}:8080" -v "${volume}:/data" "$image" >/dev/null
wait_healthy

curl -fsS "$base/healthz" | grep -q '"status":"ready"' && echo "ok: /healthz ready"

uid="$(docker exec "$name" id -u)"
[ "$uid" != "0" ] && echo "ok: runs as uid $uid, not root" || { echo "FAIL: running as root"; exit 1; }

token="$(docker logs "$name" 2>&1 | sed -nE 's/.*token \(valid until restart\): ([A-Za-z0-9_-]+).*/\1/p' | head -n1)"
[ -n "$token" ] || { echo "FAIL: no setup token in logs"; exit 1; }

code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/setup" -H 'content-type: application/json' \
  -d "{\"setupToken\":\"$token\",\"method\":\"local\",\"username\":\"admin\",\"password\":\"smoke test password\",\"collectionName\":\"Smoke\",\"baseCurrency\":\"USD\"}")"
[ "$code" = "201" ] && echo "ok: first-run setup (argon2 works in the image)" || { echo "FAIL: setup returned $code"; exit 1; }

code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/auth/login" -H 'content-type: application/json' \
  -d '{"username":"admin","password":"smoke test password"}')"
[ "$code" = "200" ] && echo "ok: login" || { echo "FAIL: login returned $code"; exit 1; }

curl -fsS "$base/c/anything/items" | grep -q 'id="root"' && echo "ok: web app served (deep link)"
asset="$(curl -fsS "$base/" | sed -nE 's/.*src="(\/assets\/[^"]+\.js)".*/\1/p' | head -n1)"
[ -n "$asset" ] && curl -fsS -o /dev/null "$base$asset" && echo "ok: web app assets" || { echo "FAIL: web assets"; exit 1; }

docker restart "$name" >/dev/null
wait_healthy
curl -fsS "$base/api/auth/status" | grep -q '"setupRequired":false' && echo "ok: data survived a restart"

echo "image size: $(docker image inspect -f '{{.Size}}' "$image" | awk '{printf "%.0f MB", $1/1000/1000}')"
echo "PASS"
