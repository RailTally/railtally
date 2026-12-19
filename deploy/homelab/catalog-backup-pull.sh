#!/usr/bin/env bash
# Runs on a machine you control at home (or anywhere off the server), once a day after the
# server's nightly job (roadmap L11). It:
#
#   1. Pulls the catalog's database backups from the server over SSH. The server's backup
#      account can only read its backup folder (rrsync -ro), and this machine connects out, so
#      nothing at home is exposed and a broken-into server can't reach these copies.
#      Files are never deleted here because the server deleted them; the newest KEEP_FILES stay.
#      It also mirrors the photos folder (people's photos, which can't be rebuilt from the database).
#   2. Optionally updates a local mirror of the public RailTally/catalog-data repository.
#   3. Optionally sends everything to one or more restic repositories (encrypted, deduplicated,
#      with history): a local disk or NAS, and Backblaze B2 through its S3-compatible API.
#
# Settings come from an env file (default /etc/railtally/catalog-backup.env; see
# catalog-backup.env.example next to this script), or from the environment.
#
#   REMOTE            rsync source on the server, e.g. catalog-backup@vps.example.com:  (required)
#   SSH_KEY           key for that account                                   (optional)
#   BACKUP_DIR        local folder for the pulled backups                    (required)
#   KEEP_FILES        how many pulled backup files to keep locally           (default 30)
#   DATA_MIRROR       clone of https://github.com/RailTally/catalog-data     (optional)
#   RESTIC_REPOS      space-separated restic repositories                    (optional)
#   RESTIC_PASSWORD_FILE  password for those repositories (keep a copy in your password manager)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY   B2 application key id / key, for s3: repositories
#   RESTIC_KEEP       forget policy      (default: --keep-daily 14 --keep-weekly 8 --keep-monthly 24)
#   PING_URL          URL fetched after a successful run, e.g. a healthchecks.io check (optional)

set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/railtally/catalog-backup.env}"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck source=/dev/null
  . "$ENV_FILE"
  set +a
fi

log() { echo "catalog-backup: $*"; }
fail() {
  echo "catalog-backup: $*" >&2
  exit 1
}

[ -n "${REMOTE:-}" ] || fail "set REMOTE (e.g. catalog-backup@vps.example.com:)"
[ -n "${BACKUP_DIR:-}" ] || fail "set BACKUP_DIR"
KEEP_FILES="${KEEP_FILES:-30}"
RESTIC_KEEP="${RESTIC_KEEP:---keep-daily 14 --keep-weekly 8 --keep-monthly 24}"

# --- 1. Pull the backups --------------------------------------------------------------------
mkdir -p "$BACKUP_DIR"
ssh_cmd="ssh -o BatchMode=yes -o ConnectTimeout=20"
if [ -n "${SSH_KEY:-}" ]; then ssh_cmd="$ssh_cmd -i $SSH_KEY -o IdentitiesOnly=yes"; fi
before="$(find "$BACKUP_DIR" -maxdepth 1 -name 'catalog-*.sqlite' | wc -l)"
rsync -a --include='catalog-*.sqlite' --exclude='*' -e "$ssh_cmd" "$REMOTE" "$BACKUP_DIR/"
after="$(find "$BACKUP_DIR" -maxdepth 1 -name 'catalog-*.sqlite' | wc -l)"
[ "$after" -gt 0 ] || fail "no backups pulled from $REMOTE"

# Photos people sent (design doc 6.9): a mirror, so a photo the maintainer removed is removed here
# too (older restic snapshots still hold it). A server with no photos yet is not an error.
if rsync -a --delete -e "$ssh_cmd" "${REMOTE}photos/" "$BACKUP_DIR/photos/" 2>/dev/null; then
  log "photos mirrored ($(find "$BACKUP_DIR/photos" -type f 2>/dev/null | wc -l) files)"
else
  log "no photos pulled (none on the server yet?)"
fi

# Keep the newest KEEP_FILES (names sort by date).
find "$BACKUP_DIR" -maxdepth 1 -name 'catalog-*.sqlite' -printf '%f\n' | sort -r | tail -n +"$((KEEP_FILES + 1))" |
  while read -r old; do rm -f "$BACKUP_DIR/$old"; done
newest="$(find "$BACKUP_DIR" -maxdepth 1 -name 'catalog-*.sqlite' -printf '%f\n' | sort | tail -n 1)"
log "pulled $((after - before)) new backup(s); newest $newest"

# A backup older than two days means the server's nightly job has stopped.
newest_day="$(echo "$newest" | sed -n 's/^catalog-\([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\).*/\1/p')"
if [ -n "$newest_day" ] && [ "$(date -u -d "$newest_day" +%s)" -lt "$(date -u -d '2 days ago' +%s)" ]; then
  fail "newest backup is from $newest_day: check the catalog's nightly job on the server"
fi

# --- 2. Mirror of the public data -----------------------------------------------------------
if [ -n "${DATA_MIRROR:-}" ]; then
  if [ ! -d "$DATA_MIRROR/.git" ]; then
    git clone -q https://github.com/RailTally/catalog-data.git "$DATA_MIRROR"
  fi
  git -C "$DATA_MIRROR" pull -q --ff-only
  log "public data mirror at $(git -C "$DATA_MIRROR" log -1 --format='%h %s')"
fi

# --- 3. restic ------------------------------------------------------------------------------
if [ -n "${RESTIC_REPOS:-}" ]; then
  command -v restic >/dev/null || fail "restic is not installed"
  [ -n "${RESTIC_PASSWORD_FILE:-}" ] || fail "set RESTIC_PASSWORD_FILE"
  export RESTIC_PASSWORD_FILE
  paths=("$BACKUP_DIR")
  if [ -n "${DATA_MIRROR:-}" ]; then paths+=("$DATA_MIRROR"); fi
  for repo in $RESTIC_REPOS; do
    export RESTIC_REPOSITORY="$repo"
    if ! restic cat config >/dev/null 2>&1; then
      log "creating restic repository $repo"
      restic init >/dev/null
    fi
    restic backup -q --tag railtally-catalog --exclude '.git' "${paths[@]}"
    # shellcheck disable=SC2086
    restic forget -q --tag railtally-catalog --prune $RESTIC_KEEP
    log "restic: $repo up to date ($(restic snapshots --json --tag railtally-catalog | grep -o '"short_id"' | wc -l) snapshots)"
  done
fi

if [ -n "${PING_URL:-}" ]; then curl -fsS -m 10 --retry 3 "$PING_URL" >/dev/null || log "ping failed"; fi
