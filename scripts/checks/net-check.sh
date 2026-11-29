#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo "--- mac ip"
ipconfig getifaddr en0
echo "--- default route"
route -n get default 2>/dev/null | head -6
echo "--- who listens on 443"
lsof -nP -iTCP:443 -sTCP:LISTEN 2>/dev/null | head -5
echo "--- our public ip"
curl -4 -s -m 10 https://api.ipify.org
echo
echo "--- https locally via 127.0.0.1"
curl -sk -m 8 -o /dev/null -w 'code=%{http_code} t=%{time_total}\n' --resolve mystoat53382472.duckdns.org:443:127.0.0.1 https://mystoat53382472.duckdns.org/
echo "--- https via public ip (hairpin) "
curl -4 -sk -m 10 -o /dev/null -w 'code=%{http_code} t=%{time_total}\n' https://mystoat53382472.duckdns.org/
echo "--- containers"
docker compose ps --format '{{.Service}} {{.Status}}' | head -20
