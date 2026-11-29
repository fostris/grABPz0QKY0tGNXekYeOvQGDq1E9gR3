#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- apply macOS Caddyfile'
cp -f Caddyfile.mac Caddyfile
grep -n 'tls /certs' Caddyfile

echo '--- restart caddy'
docker compose up -d --pull never --force-recreate caddy 2>&1 | tail -3
sleep 6

echo '--- local checks'
# Caddy needs the real SNI, so pin the domain to loopback with --resolve.
D=$(sed -n 's/^STOAT_DOMAIN=//p' .env 2>/dev/null | head -1)
D=${D:-mystoat53382472.duckdns.org}
c() { curl -sk -m 15 --resolve "$D:443:127.0.0.1" "$@"; }
c "https://$D/api/" -o /tmp/api.json -w 'api=%{http_code}\n'
head -c 250 /tmp/api.json; echo
c "https://$D/.well-known/stoat" -o /dev/null -w 'wellknown=%{http_code}\n'
c "https://$D/" -o /dev/null -w 'root=%{http_code}\n'

echo '--- caddy log tail'
docker logs stoat-caddy-1 --since 2m 2>&1 | grep -viE 'maxprocs|GOMEMLIMIT' | tail -12
echo '--- containers'
docker compose ps --format '{{.Name}}  {{.Status}}'
