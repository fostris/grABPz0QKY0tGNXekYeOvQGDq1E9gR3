#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org

echo '--- a real static asset'
F=$(find assets -type f -name '*.png' -o -type f -name '*.ogg' -o -type f -name '*.json' | head -1)
echo "file: $F"
REL="/stoat-assets/${F#assets/}"
echo "url: $REL"
curl -sk -m 10 --resolve "$D:443:127.0.0.1" -o /dev/null -w 'asset=%{http_code} type=%{content_type} size=%{size_download}\n' "https://$D$REL"

echo '--- .env.web'
cat .env.web
echo '--- Revolt.toml (features)'
grep -E 'invite_only|public_url|HOSTNAME' Revolt.toml | head -10
echo '--- mac LAN IP'
ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null
