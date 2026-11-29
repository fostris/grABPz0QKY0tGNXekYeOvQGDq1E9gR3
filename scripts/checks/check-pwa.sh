#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
c() { curl -sk -m 10 --resolve "$D:443:127.0.0.1" "$@"; }

echo "=== js bundles referenced by the page"
c "https://$D/" | grep -oE '/assets/[A-Za-z0-9_.-]+\.js' | sort -u | head -8 > /tmp/bundles.txt
cat /tmp/bundles.txt

echo
echo "=== looking for service worker / push in those bundles"
while read -r f; do
  hits=$(c "https://$D$f" | grep -oE 'serviceWorker\.register|sw\.js|service-worker\.js|pushManager|showNotification|PushManager' | sort -u | tr '\n' ' ')
  [ -n "$hits" ] && echo "$f -> $hits"
done < /tmp/bundles.txt

echo
echo "=== candidate service worker paths"
for p in sw.js service-worker.js push-sw.js worker.js; do
  printf '%s = ' "$p"
  c -o /dev/null -w '%{http_code}\n' "https://$D/$p"
done
