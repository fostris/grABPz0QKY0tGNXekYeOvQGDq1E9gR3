#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org

echo '--- websocket handshake over HTTP/1.1 (expect 101)'
curl -sk -m 10 --http1.1 --resolve "$D:443:127.0.0.1" -o /dev/null -w 'ws=%{http_code}\n' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "https://$D/ws"

echo '--- livekit http endpoint /livekit'
curl -sk -m 10 --resolve "$D:443:127.0.0.1" -o /dev/null -w 'livekit=%{http_code}\n' "https://$D/livekit"

echo '--- published ports of livekit'
docker port stoat-livekit-1 | head -30

echo '--- host listeners 7881 / 5349'
for p in 7881 5349; do printf '%s: ' $p; lsof -nP -iTCP:$p -sTCP:LISTEN 2>/dev/null | tail -n +2 | awk '{print $1}' | tr '\n' ' '; echo; done

echo '--- colima udp forwards (last minutes)'
grep -iE 'udp.*(51000|51020|3478)' ~/.colima/_lima/colima/ha.stderr.log 2>/dev/null | tail -4

echo '--- livekit log'
docker logs stoat-livekit-1 --tail 12 2>&1
