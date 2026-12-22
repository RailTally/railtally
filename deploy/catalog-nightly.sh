#!/usr/bin/env bash
# Runs on the server once a night, after the catalog has written its export and backup
# (roadmap L11, docs/community-catalog.md §7.2). Two jobs:
#
#   1. Publishes the export to the public RailTally/catalog-data repository, committing only
#      when products changed (manifest.json's date alone doesn't count).
#   2. Copies the catalog's database backups to a folder a restricted backup account can read,
#      so the homelab can pull them (deploy/homelab/catalog-backup-pull.sh). The database holds
#      admin accounts and permission records: it never goes to the public repository.
#
# Settings come from the environment (the systemd unit reads /etc/railtally/catalog-nightly.env).
# See deploy/README.md "Backups" for the one-time setup.
#
#   COMPOSE_FILE   compose file of the running stack           (default: next to this script)
#   DATA_REPO      clone of RailTally/catalog-data              (default: /srv/railtally/catalog-data)
#   DEPLOY_KEY     SSH key allowed to push to that repository   (optional; else the default key)
#   STAGE_DIR      where the backups are copied for pulling     (default: /srv/railtally/backups)
#   BACKUP_GROUP   group that may read STAGE_DIR                (optional, e.g. catalog-backup)
#   PING_URL       URL fetched after a successful run, e.g. a healthchecks.io check (optional)
#   EXPORT_SRC / BACKUP_SRC   read these folders instead of the container (for testing)
#   WITHDRAWN_COUNT           with EXPORT_SRC: the count the export must carry (unset = no check)
#   PHOTOS_SRC                read this folder instead of the container's /data/photos (for testing)
#   PHOTOS_MAX_DELETE         most photo files the mirror may delete in one night (default 100)
#   PHOTOS_ALLOW_EMPTY        set to 1 for the night after the last photo was taken down (else an emptied mirror is refused)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$here/compose.yaml}"
# Absolute, so it still resolves after the script changes folder (Codex review of 517f6ab).
case "$COMPOSE_FILE" in /*) ;; *) COMPOSE_FILE="$PWD/$COMPOSE_FILE" ;; esac
DATA_REPO="${DATA_REPO:-/srv/railtally/catalog-data}"
STAGE_DIR="${STAGE_DIR:-/srv/railtally/backups}"

log() { echo "catalog-nightly: $*"; }
fail() {
  echo "catalog-nightly: $*" >&2
  exit 1
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Fetch the export and the backups out of the catalog container (or the test folders).
fetch() { # <path in container> <test folder> <destination>
  if [ -n "$2" ]; then
    cp -R "$2" "$3"
  else
    docker compose -f "$COMPOSE_FILE" cp "catalog:$1" "$3" >/dev/null
  fi
}
# Backups first: a missing or switched-off export must not stop them reaching the homelab.
fetch /data/backups "${BACKUP_SRC:-}" "$work/backups"

# --- 1. Backups for the homelab -----------------------------------------------------------
# Backup files are named by time and never change, so new ones are added and ones the catalog
# has dropped (it keeps 14) are removed. Each file is copied under a temporary name first, so
# a pull running at the same moment never sees half a file.
mkdir -p "$STAGE_DIR"
added=0
for f in "$work/backups"/catalog-*.sqlite; do
  [ -e "$f" ] || continue
  name="$(basename "$f")"
  if [ ! -e "$STAGE_DIR/$name" ]; then
    cp "$f" "$STAGE_DIR/.$name.part"
    mv "$STAGE_DIR/.$name.part" "$STAGE_DIR/$name"
    added=$((added + 1))
  fi
done
for f in "$STAGE_DIR"/catalog-*.sqlite; do
  [ -e "$f" ] || continue
  [ -e "$work/backups/$(basename "$f")" ] || rm -f "$f"
done
chmod 750 "$STAGE_DIR"
find "$STAGE_DIR" -maxdepth 1 -type f -name 'catalog-*.sqlite' -exec chmod 640 {} +
if [ -n "${BACKUP_GROUP:-}" ]; then chgrp -R "$BACKUP_GROUP" "$STAGE_DIR"; fi
log "backups staged ($added new, $(find "$STAGE_DIR" -maxdepth 1 -name 'catalog-*.sqlite' | wc -l) kept)"

# --- 1b. Photos for the homelab (design doc 6.9) -----------------------------------------------
# People's photos live in /data/photos, named by checksum and never changed. Mirrored into
# STAGE_DIR/photos so the same read-only account can pull them. A removed photo (a takedown) is
# removed here too. A catalog with no photos folder yet is not an error, but any other failure is:
# it is reported (the run fails after the export is published) and nothing is deleted. The mirror
# first works out what it would delete (a dry run), and does nothing when that is more than
# PHOTOS_MAX_DELETE files (default 100; a takedown is a few) or would leave the staged folder
# empty (set PHOTOS_ALLOW_EMPTY=1 for the night the last photo is taken down): a container that
# restarted without its data volume would otherwise empty both copies. PHOTOS_SRC reads a folder
# instead of the container (for testing).
photos_failed=0
max_delete="${PHOTOS_MAX_DELETE:-100}"
photos_here=""
case "$max_delete" in
'' | *[!0-9]*)
  # Only the photos stop: the export below still goes out.
  echo "catalog-nightly: PHOTOS_MAX_DELETE must be a whole number, not '$max_delete'; the photos were not staged" >&2
  photos_failed=1
  photos_here=skip
  ;;
esac
if [ "$photos_here" = skip ]; then
  :
elif [ -n "${PHOTOS_SRC:-}" ]; then
  if [ -d "$PHOTOS_SRC" ]; then photos_here=yes; else photos_here=no; fi
else
  # Prints yes or no; a failure to ask (a container that is restarting) prints nothing.
  photos_here="$(docker compose -f "$COMPOSE_FILE" exec -T catalog sh -c 'if [ -d /data/photos ]; then echo yes; else echo no; fi' 2>/dev/null | tr -d '\r' || true)"
fi
if [ "$photos_here" = skip ]; then
  :
elif [ "$photos_here" = no ]; then
  # Nothing to copy. With photos already staged that is the container missing its data, not "none yet".
  if [ -d "$STAGE_DIR/photos" ] && [ "$(find "$STAGE_DIR/photos" -type f | wc -l)" -gt 0 ] && [ "${PHOTOS_ALLOW_EMPTY:-}" != 1 ]; then
    echo "catalog-nightly: the catalog has no photos folder but photos are staged; the staged copy is unchanged. Check the catalog's /data volume (set PHOTOS_ALLOW_EMPTY=1 if the photos really are gone)" >&2
    photos_failed=1
  else
    log "no photos folder yet"
  fi
elif [ "$photos_here" != yes ]; then
  echo "catalog-nightly: could not ask the catalog container whether it has photos; the staged copy is unchanged" >&2
  photos_failed=1
elif ! fetch /data/photos "${PHOTOS_SRC:-}" "$work/photos"; then
  echo "catalog-nightly: the photos could not be copied out of the container; the staged copy is unchanged" >&2
  photos_failed=1
else
  mkdir -p "$STAGE_DIR/photos"
  staged="$(find "$STAGE_DIR/photos" -type f | wc -l)"
  plan="$work/photos-plan"
  if ! rsync -a --delete -i --dry-run "$work/photos/" "$STAGE_DIR/photos/" >"$plan"; then
    echo "catalog-nightly: could not work out what the photos mirror would change; nothing changed" >&2
    photos_failed=1
  elif gone_all="$(grep -c '^\*deleting ' "$plan" || true)"; gone="$(grep -c '^\*deleting .*[^/]$' "$plan" || true)"; made="$(grep -c '^>f+++++++++' "$plan" || true)"
    [ "$gone_all" -gt "$max_delete" ] ||
      { [ "$((staged - gone + made))" -le 0 ] && [ "$staged" -gt 0 ] && [ "${PHOTOS_ALLOW_EMPTY:-}" != 1 ]; }; then
    echo "catalog-nightly: the photos mirror would delete $gone of $staged staged files (leaving $((staged - gone + made))); nothing changed. Check the catalog's /data/photos, then raise PHOTOS_MAX_DELETE or set PHOTOS_ALLOW_EMPTY=1 if it is right" >&2
    photos_failed=1
  elif rsync -a --delete --max-delete="$max_delete" "$work/photos/" "$STAGE_DIR/photos/"; then
    chmod -R u=rwX,g=rX,o= "$STAGE_DIR/photos"
    if [ -n "${BACKUP_GROUP:-}" ]; then chgrp -R "$BACKUP_GROUP" "$STAGE_DIR/photos"; fi
    log "photos staged ($(find "$STAGE_DIR/photos" -type f | wc -l) files)"
  else
    echo "catalog-nightly: staging the photos failed (rsync exit $?); look at the lines above" >&2
    photos_failed=1
  fi
fi

# --- 2. Public export -----------------------------------------------------------------------
fetch /data/exports/v1 "${EXPORT_SRC:-}" "$work/v1" ||
  fail "no export to publish (switched off after a failed rewrite? use Export now in /admin)"
[ -f "$work/v1/manifest.json" ] || fail "the export has no manifest.json; is the catalog running?"
# Every copied file must be the one the copied manifest describes: a new export swapped in
# during the copy could otherwise leave an old file beside the new manifest (Codex review of
# 92d3eb1).
# Each listed file is checked at its own path, and no unlisted one may come along (Codex review
# of 517f6ab). The manifest lists "path" before "sha256" in every file entry.
mixed="the copied export is mixed (a new one was written during the copy); it runs again tomorrow"
# A manifest cut short never ends with its closing brace on a line of its own (Codex review of
# 56e9e9a).
[ "$(tail -n 1 "$work/v1/manifest.json")" = "}" ] || fail "$mixed"
awk -F'"' '/^      "path": /{p=$4} /^      "sha256": /{print $4 "  " p}' "$work/v1/manifest.json" >"$work/sums"
# An empty catalog lists no files and has none (Codex review of 08c26cb); the count below still
# catches files the manifest doesn't list.
if [ -s "$work/sums" ]; then
  (cd "$work/v1" && sha256sum -c --quiet --status "$work/sums") || fail "$mixed"
else
  # Only a manifest that says so is an empty catalog, not one cut short (Codex review of 2d8ceb7).
  grep -q '^  "products": 0,$' "$work/v1/manifest.json" && grep -q '^  "files": \[\],$' "$work/v1/manifest.json" ||
    fail "$mixed"
fi
[ "$(find "$work/v1" -type f -name '*.jsonl.gz' | wc -l)" -eq "$(wc -l <"$work/sums")" ] || fail "$mixed"

# Never publish an export written before the latest withdrawal: it may hold what was withdrawn.
# The number in the copied manifest must match the catalog's (Codex review of 9d00418). Checked
# here and again just before the push (Codex review of 92d3eb1).
check_withdrawn() {
  local expected got
  if [ -n "${EXPORT_SRC:-}" ]; then
    expected="${WITHDRAWN_COUNT:-}"
    [ -n "$expected" ] || return 0
  else
    expected="$(docker compose -f "$COMPOSE_FILE" exec -T catalog node apps/catalog/src/main.ts withdrawn-count | tr -d '[:space:]')"
  fi
  got="$(sed -n 's/^  "withdrawn": \([0-9]*\),\{0,1\}$/\1/p' "$work/v1/manifest.json" | head -n 1)"
  [ -n "$expected" ] && [ "$got" = "$expected" ] ||
    fail "the export predates a withdrawal (export ${got:-none}, catalog ${expected:-unknown}); use Export now in /admin"
}
check_withdrawn
[ -d "$DATA_REPO/.git" ] || fail "$DATA_REPO is not a clone of RailTally/catalog-data"
if [ -n "${DEPLOY_KEY:-}" ]; then
  export GIT_SSH_COMMAND="ssh -i $DEPLOY_KEY -o IdentitiesOnly=yes"
fi
cd "$DATA_REPO"
git fetch -q origin
git reset -q --hard origin/main
rm -rf v1
cp -R "$work/v1" v1
git add -A v1
if git diff --cached --quiet -- v1 ':(exclude)v1/manifest.json'; then
  git reset -q --hard
  log "export unchanged, nothing to publish"
else
  products="$(sed -n 's/^  "products": \([0-9]*\),$/\1/p' v1/manifest.json | head -n 1)"
  noun=products
  [ "$products" = 1 ] && noun=product
  git commit -q -m "Export $(date -u +%Y-%m-%d): ${products:-?} $noun"
  # A withdrawal during the fetch above would make this export stale: check once more. (One
  # landing in the second of the push itself can't be ruled out from here; that product was
  # public until then anyway, and the next night's export drops it.)
  check_withdrawn
  git push -q origin HEAD:main
  log "export published ($products $noun)"
fi

[ "$photos_failed" = 0 ] || fail "the photos were not staged (see above); the database backups and the export are done"

if [ -n "${PING_URL:-}" ]; then curl -fsS -m 10 --retry 3 "$PING_URL" >/dev/null || log "ping failed"; fi
