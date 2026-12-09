#!/usr/bin/env bash
# Runs on the server once a month (deploy/systemd/geo-update.timer): puts DB-IP's free
# "IP to City Lite" file into the demo's data folder, for the demo visit counts by
# state/province (docs/data-model.md §2 demo_visits). The file stays on the server: it is
# never in the Docker image, and normal installs never use it. Licence: CC BY 4.0, credited on
# the demo page and in `demo-stats`.
#
#   COMPOSE_FILE   compose file of the running stack   (default: next to this script)
#   GEO_URL        download this .mmdb.gz instead       (testing; default: this month's, else last month's)
#
# The demo reads the file at its next start after 10 quiet minutes, so no restart is needed.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$here/compose.yaml}"
case "$COMPOSE_FILE" in /*) ;; *) COMPOSE_FILE="$PWD/$COMPOSE_FILE" ;; esac
TARGET=/data/geo/dbip-city-lite.mmdb

log() { echo "geo-update: $*"; }
fail() {
  echo "geo-update: $*" >&2
  exit 1
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() { curl -fsSL --retry 3 --max-time 600 -o "$work/city.mmdb.gz" "$1"; }

if [ -n "${GEO_URL:-}" ]; then
  fetch "$GEO_URL" || fail "could not download $GEO_URL"
else
  # DB-IP publishes each month's file early in the month; until then, last month's.
  this="$(date -u +%Y-%m)"
  last="$(date -u -d "$(date -u +%Y-%m-01) -1 day" +%Y-%m)"
  base=https://download.db-ip.com/free/dbip-city-lite
  fetch "$base-$this.mmdb.gz" || fetch "$base-$last.mmdb.gz" || fail "could not download $base-$this.mmdb.gz or -$last"
fi

gunzip "$work/city.mmdb.gz" || fail "the download isn't a gzip file"
file="$work/city.mmdb"
# A real one is over 100 MB and ends with the MaxMind DB metadata marker.
size="$(stat -c %s "$file")"
[ "$size" -gt 50000000 ] || fail "the file is only $size bytes: not a city file"
# Through a file, not a pipe: grep -q stopping early would fail the pipe under pipefail.
tail -c 131072 "$file" >"$work/end"
grep -aq 'MaxMind.com' "$work/end" || fail "the file has no MaxMind DB metadata"
chmod 644 "$file"

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
compose exec -T demo mkdir -p /data/geo
compose cp "$file" "demo:$TARGET.new"
# Swapped in by renaming, so the demo never reads half a file.
compose exec -T demo mv -f "$TARGET.new" "$TARGET"
log "installed $(basename "${GEO_URL:-dbip-city-lite}") ($((size / 1000000)) MB) at $TARGET"
