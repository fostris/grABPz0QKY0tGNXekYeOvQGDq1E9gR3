#!/bin/bash
# Daily encrypted backup of the Stoat database and configuration.
# Installed by scripts/setup/setup-backup.sh as a launchd agent.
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
WEEKLY_DIR="$BACKUP_DIR/weekly"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
WEEKLY_RETENTION_DAYS="${WEEKLY_RETENTION_DAYS:-28}"
AGE_RECIPIENT="${AGE_RECIPIENT:-}"
OFFSITE_DIR="${OFFSITE_DIR:-}"
OFFSITE_REQUIRED="${OFFSITE_REQUIRED:-0}"

STAMP=$(date +%Y%m%d-%H%M)
DOW=$(date +%u) # 7 = Sunday

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
die() { log "ERROR: $*"; exit 1; }

[ -n "$AGE_RECIPIENT" ] || die "AGE_RECIPIENT is not set in $CONF"
command -v age >/dev/null 2>&1 || die "age not found (brew install age)"
docker compose ps >/dev/null 2>&1 || die "docker compose is not available in $ROOT"

mkdir -p "$DAILY_DIR" "$WEEKLY_DIR"
chmod 700 "$BACKUP_DIR" "$DAILY_DIR" "$WEEKLY_DIR"

AVAIL_MB=$(df -Pm "$BACKUP_DIR" | awk 'NR==2 {print $4}')
[ -n "$AVAIL_MB" ] && [ "$AVAIL_MB" -ge 2048 ] || die "less than 2 GiB free on the backup volume"

umask 077
DB_PLAIN="$DAILY_DIR/.db-$STAMP.gz"
CFG_PLAIN="$DAILY_DIR/.config-$STAMP.tgz"
cleanup() { rm -f "$DB_PLAIN" "$CFG_PLAIN"; }
trap cleanup EXIT

log "dumping MongoDB database revolt"
docker compose exec -T database mongodump --db revolt --archive --gzip > "$DB_PLAIN"
[ -s "$DB_PLAIN" ] || die "mongodump produced an empty file"

log "packing configuration"
FILES=(
    Revolt.toml secrets.env soundboard.env revcord.env livekit.yml
    .env .env.web stoat.json Caddyfile compose.yml mappings.json
)
EXIST=()
for f in "${FILES[@]}"; do
    [ -e "$f" ] && EXIST+=("$f")
done
for d in assets acme certs revcord data/revcord data/caddy-data data/caddy-config soundboard; do
    [ -d "$d" ] && EXIST+=("$d")
done
[ "${#EXIST[@]}" -gt 0 ] || die "no configuration files found"
tar czf "$CFG_PLAIN" "${EXIST[@]}"

DB_ENC="$DAILY_DIR/db-$STAMP.gz.age"
CFG_ENC="$DAILY_DIR/config-$STAMP.tgz.age"
encrypt() {
    age -r "$AGE_RECIPIENT" -o "$2" "$1"
    [ -s "$2" ] || die "encryption produced an empty file: $2"
    rm -f "$1"
}
encrypt "$DB_PLAIN" "$DB_ENC"
encrypt "$CFG_PLAIN" "$CFG_ENC"

(
    cd "$DAILY_DIR"
    shasum -a 256 "$(basename "$DB_ENC")" "$(basename "$CFG_ENC")" > "SHA256-$STAMP.txt"
)

if [ "$DOW" = "7" ]; then
    cp -p "$DB_ENC" "$CFG_ENC" "$DAILY_DIR/SHA256-$STAMP.txt" "$WEEKLY_DIR/"
    log "weekly copy created"
fi

find "$DAILY_DIR" -type f -name 'db-*.age' -mtime +"$RETENTION_DAYS" -delete
find "$DAILY_DIR" -type f -name 'config-*.age' -mtime +"$RETENTION_DAYS" -delete
find "$DAILY_DIR" -type f -name 'SHA256-*.txt' -mtime +"$RETENTION_DAYS" -delete
find "$WEEKLY_DIR" -type f -mtime +"$WEEKLY_RETENTION_DAYS" -delete

if [ -n "$OFFSITE_DIR" ]; then
    if [ -d "$OFFSITE_DIR" ]; then
        mkdir -p "$OFFSITE_DIR/daily" "$OFFSITE_DIR/weekly"
        rsync -a --delete "$DAILY_DIR/" "$OFFSITE_DIR/daily/"
        rsync -a --delete "$WEEKLY_DIR/" "$OFFSITE_DIR/weekly/"
        log "offsite copy updated: $OFFSITE_DIR"
    elif [ "$OFFSITE_REQUIRED" = "1" ]; then
        die "OFFSITE_DIR is not available: $OFFSITE_DIR"
    else
        log "WARNING: OFFSITE_DIR is not available: $OFFSITE_DIR"
    fi
else
    if [ "$OFFSITE_REQUIRED" = "1" ]; then
        die "OFFSITE_DIR is not set"
    fi
    log "WARNING: OFFSITE_DIR is not set; offsite copy skipped"
fi

log "backup complete: $(du -sh "$DAILY_DIR" | awk '{print $1}') in $DAILY_DIR"
ls -lh "$DB_ENC" "$CFG_ENC"
