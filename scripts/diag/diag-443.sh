#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- published ports'
docker port stoat-caddy-1
echo '--- listeners on the Mac host'
for p in 80 443; do printf '%s: ' $p; lsof -nP -iTCP:$p -sTCP:LISTEN 2>/dev/null | tail -n +2 | awk '{print $1"/"$2}' | tr '\n' ' '; echo; done
echo '--- tcp probe'
for p in 80 443; do printf '%s ' $p; nc -zv -w 2 127.0.0.1 $p 2>&1 | tail -1; done
echo '--- inside container'
docker exec stoat-caddy-1 sh -c 'netstat -lntp 2>/dev/null || ss -lntp' 2>&1 | head -10
echo '--- plain http fetch'
curl -s -m 10 -H 'Host: mystoat53382472.duckdns.org' http://127.0.0.1/.well-known/stoat -o /dev/null -w 'http=%{http_code}\n' 2>&1
echo '--- caddy full recent log'
docker logs stoat-caddy-1 --since 10m 2>&1 | grep -iE 'error|listen|address|443' | tail -15
