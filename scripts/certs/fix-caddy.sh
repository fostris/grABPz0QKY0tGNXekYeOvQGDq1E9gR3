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
curl -sk -m 15 -H 'Host: mystoat53382472.duckdns.org' https://127.0.0.1/api/ -o /tmp/api.json -w 'api=%{http_code}\n'
head -c 250 /tmp/api.json; echo
curl -sk -m 15 -H 'Host: mystoat53382472.duckdns.org' https://127.0.0.1/.well-known/stoat -w '\nwellknown=%{http_code}\n'
curl -sk -m 15 -o /dev/null -H 'Host: mystoat53382472.duckdns.org' https://127.0.0.1/ -w 'root=%{http_code}\n'

echo '--- caddy log tail'
docker logs stoat-caddy-1 --since 2m 2>&1 | grep -viE 'maxprocs|GOMEMLIMIT' | tail -12
echo '--- containers'
docker compose ps --format '{{.Name}}  {{.Status}}'
