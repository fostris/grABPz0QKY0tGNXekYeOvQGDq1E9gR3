#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
c() { curl -sk -m 10 --resolve "$D:443:127.0.0.1" "$@"; }
c "https://$D/assets/index-C4-9zOv8.js" -o /tmp/bundle.js
echo "=== context around serviceWorker.register"
grep -oE '.{120}serviceWorker\.register.{160}' /tmp/bundle.js | head -4
echo
echo "=== context around pushManager"
grep -oE '.{100}pushManager.{120}' /tmp/bundle.js | head -3
echo
echo "=== any quoted path ending in .js near 'sw'"
grep -oE '["'"'"'][^"'"'"']{0,40}(sw|push)[^"'"'"']{0,40}\.js["'"'"']' /tmp/bundle.js | sort -u | head -10
