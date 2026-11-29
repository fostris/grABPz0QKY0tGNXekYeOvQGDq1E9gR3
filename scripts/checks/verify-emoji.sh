#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
c() { curl -sk -m 25 --resolve "$D:443:127.0.0.1" "$@"; }

echo "=== bundle from our domain"
JS=$(c "https://$D/" | grep -oE '/assets/index-[A-Za-z0-9_-]+\.js' | head -1)
echo "js=$JS"
c "https://$D$JS" | grep -o '"/emoji/[^"]*"' | head -2
echo -n "hardcoded CDN refs left: "; c "https://$D$JS" | grep -c 'static.stoat.chat/emoji'
echo -n "default pack in bundle: "; c "https://$D$JS" | grep -o '"appearance:unicode_emoji":"[a-z0-9-]*"' | tail -1

echo
echo "=== /emoji/ twice each (2nd should be HIT)"
for p in twemoji/1f600.svg twemoji/1f44d.svg twemoji/2764-fe0f.svg twemoji/1f525.svg twemoji/1f9d1-200d-1f4bb.svg twemoji/1f468-200d-1f469-200d-1f467.svg; do
  for i in 1 2; do
    printf '%-40s #%s ' "$p" "$i"
    c -D - -o /dev/null "https://$D/emoji/$p?v=1" 2>/dev/null \
      | tr -d '\r' | awk 'BEGIN{IGNORECASE=1} /^HTTP/{code=$2} /^content-type/{ct=$2} /^x-emoji-cache/{hit=$2} END{printf "code=%s type=%s cache=%s\n", code, ct, hit}'
  done
done

echo
echo "=== site + api"
c -o /dev/null -w 'root=%{http_code}\n' "https://$D/"
c -o /dev/null -w 'api=%{http_code}\n' "https://$D/api/"
