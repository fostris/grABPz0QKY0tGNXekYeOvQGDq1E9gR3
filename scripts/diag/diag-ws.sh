#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org

echo '--- events container log'
docker logs stoat-events-1 --tail 20 2>&1
echo '--- inside-container reachability (from caddy)'
docker exec stoat-caddy-1 sh -c 'wget -qO- -T 3 http://events:14703/ 2>&1 | head -c 200; echo; echo rc=$?' 2>&1
echo '--- ws with verbose caddy log'
docker logs stoat-caddy-1 --since 3m 2>&1 | grep -iE 'ws|events|error' | tail -10
echo '--- real asset file check (find one)'
ls assets | head -5
curl -sk -m 10 --resolve "$D:443:127.0.0.1" -o /dev/null -w 'assets-root=%{http_code}\n' "https://$D/stoat-assets/"
echo '--- api docs / smoke: fetch a known public endpoint'
curl -sk -m 10 --resolve "$D:443:127.0.0.1" "https://$D/api/" -o /dev/null -w 'api=%{http_code}\n'
