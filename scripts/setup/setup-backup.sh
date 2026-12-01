#!/bin/bash
# One-time setup for the daily Stoat backup: age key, config, launchd agent.
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
die() { log "ERROR: $*"; exit 1; }

command -v age >/dev/null 2>&1 || die "age not found (brew install age)"
command -v age-keygen >/dev/null 2>&1 || die "age-keygen not found"

AGE_DIR="$HOME/.age"
AGE_KEY="$AGE_DIR/key.txt"
CONF="$HOME/.stoat-backup.env"
PLIST="$HOME/Library/LaunchAgents/org.stoat.backup.plist"
OLD_PLIST="$HOME/Library/LaunchAgents/com.stoat.backup.plist"

mkdir -p "$AGE_DIR"
chmod 700 "$AGE_DIR"
if [ ! -f "$AGE_KEY" ]; then
    log "generating age key: $AGE_KEY"
    age-keygen -o "$AGE_KEY" >/dev/null
fi
chmod 600 "$AGE_KEY"
RECIPIENT=$(awk '/^# public key: / {print $4}' "$AGE_KEY")
[ -n "$RECIPIENT" ] || die "could not read the public key from $AGE_KEY"

if [ ! -f "$CONF" ]; then
    log "writing $CONF"
    cat > "$CONF" <<EOF
AGE_RECIPIENT=$RECIPIENT
BACKUP_DIR=$ROOT/backup
RETENTION_DAYS=7
WEEKLY_RETENTION_DAYS=28
# OFFSITE_DIR=/Volumes/StoatBackup
# OFFSITE_REQUIRED=1
EOF
fi
chmod 600 "$CONF"

mkdir -p "$ROOT/backup/daily" "$ROOT/backup/weekly" "$ROOT/logs"
chmod 700 "$ROOT/backup" "$ROOT/backup/daily" "$ROOT/backup/weekly"
chmod 700 "$ROOT/scripts/backup/backup.sh" "$ROOT/scripts/backup/restore-test.sh"

if [ -f "$OLD_PLIST" ]; then
    log "retiring stale com.stoat.backup.plist"
    launchctl bootout "gui/$(id -u)/com.stoat.backup" 2>/dev/null || true
    mv "$OLD_PLIST" "$OLD_PLIST.bak-$(date +%Y%m%d-%H%M)"
fi

log "installing $PLIST"
sed "s|__ROOT__|$ROOT|g" "$ROOT/scripts/setup/org.stoat.backup.plist" > "$PLIST"
chmod 644 "$PLIST"

launchctl bootout "gui/$(id -u)/org.stoat.backup" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl enable "gui/$(id -u)/org.stoat.backup"

log "running the first backup"
"$ROOT/scripts/backup/backup.sh"

log "restore test"
"$ROOT/scripts/backup/restore-test.sh"

log "agent state"
launchctl print "gui/$(id -u)/org.stoat.backup" | grep -E 'state|program|next fire|last exit' || true
log "IMPORTANT: keep a copy of $AGE_KEY outside this Mac (password manager or paper); without it the encrypted backups cannot be restored"
log "done"
