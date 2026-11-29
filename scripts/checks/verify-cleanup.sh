#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '=== redis answers'
docker exec pentest-copilot-redis-1 redis-cli ping 2>&1 | head -2

echo '=== mongo answers'
docker exec pentest-copilot-mongodb-1 mongosh --quiet --eval 'db.runCommand({ping:1}).ok' 2>&1 | tail -2

echo '=== frontend before restart'
curl -s -m 8 -o /dev/null -w 'http=%{http_code}\n' http://127.0.0.1:3000/ 2>&1

echo '=== restarting frontend so it drops stale connections to the old containers'
docker restart pentest-copilot-frontend-1 >/dev/null 2>&1
sleep 10
curl -s -m 8 -o /dev/null -w 'http=%{http_code}\n' http://127.0.0.1:3000/ 2>&1
docker logs --tail 8 pentest-copilot-frontend-1 2>&1 | tail -8

echo
echo '=== stoat still healthy'
docker compose ps --format '{{.Name}}  {{.Status}}' | grep -cE 'Up'
curl -sk -m 10 --resolve mystoat53382472.duckdns.org:443:127.0.0.1 https://mystoat53382472.duckdns.org/api/ -o /dev/null -w 'stoat api=%{http_code}\n'

echo
echo '=== LAN-exposed ports now (0.0.0.0) vs localhost-only (127.0.0.1)'
docker ps --format '{{.Names}}' | while read -r n; do docker port "$n" 2>/dev/null | sed "s|^|$n  |"; done \
  | grep -vE 'stoat-livekit-1  [0-9]+/udp -> (\[::\]|0\.0\.0\.0):51' | grep -vE '^$'
