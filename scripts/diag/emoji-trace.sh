#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

U="https://static.stoat.chat/emoji/fluent-3d/1f600.svg?v=1"
echo "=== plain attempt, stage timings"
curl -4 -s -o /dev/null -m 40 \
  -w 'dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} total=%{time_total} code=%{http_code} size=%{size_download}\n' "$U"
echo
echo "=== http1.1"
curl -4 --http1.1 -s -o /dev/null -m 40 \
  -w 'first=%{time_starttransfer} total=%{time_total} code=%{http_code} size=%{size_download}\n' "$U"
echo
echo "=== same file, forced to another Cloudflare edge"
for ip in 104.21.50.38 172.67.200.144; do
  printf 'edge %s: ' "$ip"
  curl -4 -s -o /dev/null --resolve "static.stoat.chat:443:$ip" -m 25 \
    -w 'code=%{http_code} size=%{size_download} total=%{time_total}\n' "$U"
done
echo
echo "=== the same artwork from GitHub instead of the CDN"
curl -4 -s -o /dev/null -m 25 -w 'github code=%{http_code} size=%{size_download}\n' -L \
  "https://raw.githubusercontent.com/microsoft/fluentui-emoji/main/assets/Grinning%20face/3D/grinning_face_3d.png"
echo
echo "=== 64KB dummy from another Cloudflare host for comparison"
curl -4 -s -o /dev/null -m 25 -w 'dummy code=%{http_code} size=%{size_download}\n' "https://speed.cloudflare.com/__down?bytes=65536"
