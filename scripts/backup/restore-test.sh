#!/bin/bash
# Restore the latest encrypted backup into a separate database and verify it.
# Safe to run on the live host: the production database is not touched.
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT"

CONF="${STOAT_BACKUP_ENV:-$HOME/.stoat-backup.env}"
if [ -f "$CONF" ]; then
    # shellcheck disable=SC1090
    . "$CONF"
fi

BACKUP_DIR="${BACKUP_DIR:-$ROOT/backup}"
DAILY_DIR="$BACKUP_DIR/daily"
AGE_KEY="${AGE_KEY:-$HOME/.age/key.txt}"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
die() { log "ERROR: $*"; exit 1; }

[ -f "$AGE_KEY" ] || die "age key not found: $AGE_KEY"
command -v age >/dev/null 2>&1 || die "age not found"
docker compose ps >/dev/null 2>&1 || die "docker compose is not available in $ROOT"

DB_ENC=$(ls -1t "$DAILY_DIR"/db-*.age 2>/dev/null | head -1 || true)
CFG_ENC=$(ls -1t "$DAILY_DIR"/config-*.age 2>/dev/null | head -1 || true)
[ -n "$DB_ENC" ] || die "no db-*.age in $DAILY_DIR"
[ -n "$CFG_ENC" ] || die "no config-*.age in $DAILY_DIR"

STAMP=$(basename "$DB_ENC" .gz.age | sed 's/^db-//')
CHECK="$DAILY_DIR/SHA256-$STAMP.txt"
if [ -f "$CHECK" ]; then
    log "verifying checksums"
    (cd "$DAILY_DIR" && shasum -a 256 -c "SHA256-$STAMP.txt")
fi

TMP=$(mktemp -d)
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

log "decrypting $DB_ENC"
age -d -i "$AGE_KEY" "$DB_ENC" > "$TMP/db.gz"
[ -s "$TMP/db.gz" ] || die "decrypted database dump is empty"

log "checking that the config archive decrypts and lists"
age -d -i "$AGE_KEY" "$CFG_ENC" | tar tzf - >/dev/null

log "restoring into revolt_restore"
docker compose exec -T database mongorestore --archive --gzip --drop \
    --nsFrom='revolt.*' --nsTo='revolt_restore.*' < "$TMP/db.gz"

LIVE=$(docker compose exec -T database mongosh --quiet revolt --eval \
    'JSON.stringify({users:db.users.countDocuments({}),channels:db.channels.countDocuments({}),servers:db.servers.countDocuments({}),messages:db.messages.countDocuments({})})')
RESTORED=$(docker compose exec -T database mongosh --quiet revolt_restore --eval \
    'JSON.stringify({users:db.users.countDocuments({}),channels:db.channels.countDocuments({}),servers:db.servers.countDocuments({}),messages:db.messages.countDocuments({})})')

log "live:     $LIVE"
log "restored: $RESTORED"

USERS=$(printf '%s' "$RESTORED" | sed -n 's/.*"users":\([0-9]*\).*/\1/p')
CHANNELS=$(printf '%s' "$RESTORED" | sed -n 's/.*"channels":\([0-9]*\).*/\1/p')
[ "${USERS:-0}" -gt 0 ] || die "restored database has no users"
[ "${CHANNELS:-0}" -gt 0 ] || die "restored database has no channels"

log "dropping revolt_restore"
docker compose exec -T database mongosh --quiet revolt_restore --eval 'db.dropDatabase()' >/dev/null

log "restore test passed"
