#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
echo '--- api'
curl -sk -m 20 --resolve "$D:443:127.0.0.1" "https://$D/api/" -o /tmp/api.json -w 'code=%{http_code} size=%{size_download}\n'
head -c 400 /tmp/api.json; echo
echo '--- wellknown'
curl -sk -m 20 --resolve "$D:443:127.0.0.1" "https://$D/.well-known/stoat" -w '\ncode=%{http_code}\n'
echo '--- root page'
curl -sk -m 20 --resolve "$D:443:127.0.0.1" "https://$D/" -o /tmp/root.html -w 'code=%{http_code} size=%{size_download}\n'
grep -o '<title>[^<]*</title>' /tmp/root.html | head -2
echo '--- ws upgrade probe (expect 101 or 400/426, not 000)'
curl -sk -m 10 --resolve "$D:443:127.0.0.1" -o /dev/null -w 'ws=%{http_code}\n' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "https://$D/ws"
echo '--- cert seen by handshake'
echo | openssl s_client -connect 127.0.0.1:443 -servername "$D" 2>/dev/null | openssl x509 -noout -subject -dates -ext subjectAltName 2>/dev/null
echo '--- assets'
curl -sk -m 10 --resolve "$D:443:127.0.0.1" -o /dev/null -w 'assets=%{http_code}\n' "https://$D/stoat-assets/"
