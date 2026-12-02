#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
c() { curl -sk -m 30 --resolve "$D:443:127.0.0.1" "$@"; }

echo "=== services"
docker compose ps --format 'table {{.Service}}\t{{.Status}}' | grep -E 'SERVICE|web|emoji-cache|caddy|api|events|invites'

echo
echo "=== endpoints"
c -o /dev/null -w 'root=%{http_code}  ' "https://$D/"
c -o /dev/null -w 'api=%{http_code}  ' "https://$D/api/"
c -o /dev/null -w 'ws=%{http_code}  ' --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "https://$D/ws"
c -o /dev/null -w 'invites=%{http_code}\n' "https://$D/invites/api/health"

echo
echo "=== 15 emoji through our domain (mixed packs, sequences)"
bad=0
for p in twemoji/1f600 twemoji/1f44d twemoji/2764-fe0f twemoji/1f3f3-fe0f-200d-1f308 twemoji/1f1f7-1f1fa twemoji/1f9d1-200d-1f4bb fluent-3d/1f600 fluent-flat/1f44d noto/1f680 mutant/263a-fe0f twemoji/1f984 twemoji/1f469-200d-1f4bb twemoji/1f468-200d-1f469-200d-1f467-200d-1f466 twemoji/1fae0 noto/1f9d1-200d-1f4bb; do
  code=$(c -o /dev/null -w '%{http_code}' "https://$D/emoji/$p.svg?v=1")
  [ "$code" = "200" ] || { bad=$((bad+1)); echo "  FAIL $p -> $code"; }
done
echo "failed: $bad / 15"

echo
echo "=== cached files"
docker compose exec -T emoji-cache sh -c 'find /cache -type f | wc -l; du -sh /cache'
