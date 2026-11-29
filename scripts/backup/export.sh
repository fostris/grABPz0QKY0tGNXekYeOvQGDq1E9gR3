#!/usr/bin/env bash
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

# Run INSIDE WSL Ubuntu on the old Windows host:
#   wsl -d Ubuntu -- bash /mnt/d/ai/ds-self/stoat-mac/scripts/backup/export.sh
#
# Stops the stack, packs everything needed for the Mac into
# D:\ai\ds-self\stoat-mac\backup, then starts the stack again.
set -euo pipefail

SRC=/home/user/stoat
OUT=/mnt/d/ai/ds-self/stoat-mac/backup
STAMP=$(date +%Y%m%d-%H%M)

cd "$SRC"
mkdir -p "$OUT"

echo "== stopping the stack (graceful, so MongoDB files are consistent)"
docker compose stop

# Whatever happens below, bring the site back up.
trap 'cd "$SRC" && docker compose start >/dev/null 2>&1 || true' EXIT

echo "== packing configuration and static files"
# NOTE: Caddyfile and livekit.yml are deliberately NOT packed - the macOS
# variants (Caddyfile.mac, livekit.mac.yml) differ in certificate paths.
EXTRA=()
for f in revcord.env mappings.json; do
    if [ -f "$f" ]; then
        EXTRA+=("$f")
    fi
done
if [ -d data/revcord ]; then
    EXTRA+=(data/revcord)
fi
tar czf "$OUT/config-$STAMP.tgz" \
    Revolt.toml secrets.env .env .env.web stoat.json \
    assets acme data/caddy-data data/caddy-config "${EXTRA[@]}"

echo "== packing service state"
tar czf "$OUT/db-$STAMP.tgz"     -C data/db .
tar czf "$OUT/minio-$STAMP.tgz"  -C data/minio .
tar czf "$OUT/rabbit-$STAMP.tgz" -C data/rabbit .

echo "== packing TLS certificates (same lineage, no new ACME order needed)"
tar czf "$OUT/certs-$STAMP.tgz" -C /etc letsencrypt

echo
echo "== bundle:"
ls -lh "$OUT"/*-"$STAMP".tgz
echo
echo "STAMP=$STAMP"
echo
echo "Copy the five *-$STAMP.tgz files to the Mac (AirDrop, USB or a share),"
echo "put them in the project root and run:  scripts/backup/import.sh $STAMP"
