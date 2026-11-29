#!/bin/bash
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

# Run on the Mac Studio from the project root, with the five *-<STAMP>.tgz
# files placed in the project root:
#
#   scripts/backup/import.sh 20261128-0030
#
# Requires Colima already running and `docker` on PATH.
set -euo pipefail

STAMP="${1:-}"
if [ -z "$STAMP" ]; then
  echo "usage: scripts/backup/import.sh YYYYmmdd-HHMM   (see the exported file names)" >&2
  exit 1
fi

for f in config db minio rabbit certs; do
  if [ ! -f "$f-$STAMP.tgz" ]; then
    echo "missing $f-$STAMP.tgz" >&2
    exit 1
  fi
done

echo "== docker/colima check"
docker info >/dev/null || { echo "Docker is not reachable. Run: colima start" >&2; exit 1; }

echo "== restoring configuration, assets and certificates"
tar xzf "config-$STAMP.tgz"

# The old host's Caddyfile/livekit.yml (if an older bundle carries them) use
# /etc/letsencrypt paths; the macOS variants below point at ./certs instead.
[ -f Caddyfile.mac ]   && cp -f Caddyfile.mac Caddyfile
[ -f livekit.mac.yml ] && cp -f livekit.mac.yml livekit.yml

rm -rf certs
tar xzf "certs-$STAMP.tgz"          # creates ./letsencrypt
mv letsencrypt certs
chmod 600 certs/archive/*/privkey*.pem certs/live/*/privkey.pem 2>/dev/null || true

echo "== pointing the renewal config at the container paths"
sed -i '' 's#^webroot_path = .*#webroot_path = /var/www/acme,#' certs/renewal/*.conf
sed -i '' '/^renew_hook = /d' certs/renewal/*.conf

echo "== restoring named volumes"
for spec in db:stoat_db minio:stoat_minio rabbit:stoat_rabbit; do
  key="${spec%%:*}"
  vol="${spec##*:}"
  echo "   $vol"
  docker volume create "$vol" >/dev/null
  docker run --rm -v "$vol":/target -v "$PWD":/backup alpine:3 \
    sh -c "cd /target && tar xzf /backup/$key-$STAMP.tgz"
done

echo "== starting the stack"
docker compose up -d

echo
echo "Waiting for the database ..."
for i in $(seq 1 60); do
  if docker compose exec -T database mongosh --quiet --eval 'db.runCommand({ping:1}).ok' 2>/dev/null | grep -q 1; then
    echo "database is up"
    break
  fi
  sleep 2
done

docker compose ps
echo
echo "Done. Check: https://mystoat53382472.duckdns.org/"
if [ -f revcord.env ]; then
  echo "Discord/Stoat bridge settings were restored. Start it with: scripts/deploy/revcord-up.sh"
fi
