#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

sleep 20
echo '--- stoat containers'
docker compose ps --format '{{.Name}}  {{.Status}}'
echo '--- all containers (count)'
docker ps --format '{{.Names}}' | wc -l
docker ps --format '{{.Names}}' | grep -vE '^stoat-' | tr '\n' ' '; echo
echo '--- forwarded ports'
for p in 80 443 7881 5349; do printf '%s: ' $p; lsof -nP -iTCP:$p -sTCP:LISTEN 2>/dev/null | tail -n +2 | awk '{print $1}' | tr '\n' ' '; echo; done
echo '--- probes'
curl -sk -m 10 --resolve mystoat53382472.duckdns.org:443:127.0.0.1 https://mystoat53382472.duckdns.org/api/ -o /dev/null -w 'api=%{http_code}\n'
curl -sk -m 10 --http1.1 --resolve mystoat53382472.duckdns.org:443:127.0.0.1 -o /dev/null -w 'ws=%{http_code}\n' -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://mystoat53382472.duckdns.org/ws
