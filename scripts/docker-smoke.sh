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

docker run -d --name "$name" -p "${port}:8080" -v "${volume}:/data" "$image" >/dev/null
wait_healthy

expect "/healthz ready" '"status":"ready"' curl -fsS "$base/healthz"

uid="$(docker exec "$name" id -u)"
[ "$uid" != "0" ] && echo "ok: runs as uid $uid, not root" || { echo "FAIL: running as root"; exit 1; }

token="$(docker logs "$name" 2>&1 | sed -nE 's/.*token \(valid until restart\): ([A-Za-z0-9_-]+).*/\1/p' | head -n1)"
[ -n "$token" ] || { echo "FAIL: no setup token in logs"; exit 1; }

code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/setup" -H 'content-type: application/json' \
  -d "{\"setupToken\":\"$token\",\"method\":\"local\",\"username\":\"admin\",\"password\":\"smoke test password\",\"collectionName\":\"Smoke\",\"baseCurrency\":\"USD\"}")"
[ "$code" = "201" ] && echo "ok: first-run setup (argon2 works in the image)" || { echo "FAIL: setup returned $code"; exit 1; }

jar="$(mktemp)"
code="$(curl -s -o /dev/null -w '%{http_code}' -c "$jar" -X POST "$base/api/auth/login" -H 'content-type: application/json' \
  -d '{"username":"admin","password":"smoke test password"}')"
[ "$code" = "200" ] && echo "ok: login" || { echo "FAIL: login returned $code"; exit 1; }

# Photo processing uses a native library (sharp); prove it works in this image.
collection="$(curl -fsS -b "$jar" "$base/api/collections" | sed -nE 's/.*"id":"([^"]+)".*/\1/p' | head -n1)"
jpeg="$(mktemp)"
echo '/9j/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAQT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCKAEr/2Q==' | base64 -d > "$jpeg"
code="$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" -H "origin: http://localhost:8080" -F "file=@$jpeg;filename=smoke.jpg" \
  "$base/api/collections/$collection/attachments")"
[ "$code" = "201" ] && echo "ok: photo upload (sharp works in the image)" || { echo "FAIL: upload returned $code"; exit 1; }
rm -f "$jar" "$jpeg"

expect "web app served (deep link)" 'id="root"' curl -fsS "$base/c/anything/items"
asset="$(curl -fsS "$base/" | sed -nE 's/.*src="(\/assets\/[^"]+\.js)".*/\1/p' | head -n1)"
[ -n "$asset" ] && curl -fsS -o /dev/null "$base$asset" && echo "ok: web app assets" || { echo "FAIL: web assets"; exit 1; }

docker restart "$name" >/dev/null
wait_healthy
expect "data survived a restart" '"setupRequired":false' curl -fsS "$base/api/auth/status"

echo "image size: $(docker image inspect -f '{{.Size}}' "$image" | awk '{printf "%.0f MB", $1/1000/1000}')"
echo "PASS"
