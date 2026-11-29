#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo "Mac has no Kaspersky - if these succeed, the problem is local to the Windows PC."
for u in \
  "https://static.stoat.chat/emoji/fluent-3d/1f600.svg?v=1" \
  "https://static.stoat.chat/emoji/fluent-3d/1f44d.svg?v=1" \
  "https://static.stoat.chat/emoji/fluent-flat/1f44d.svg?v=1" \
  "https://static.stoat.chat/emoji/twemoji/1f600.svg?v=1"
do
  printf '%-62s ' "$(basename "$u")"
  curl -4 -s -o /dev/null -w "code=%{http_code} size=%{size_download} time=%{time_total}\n" -m 30 "$u"
done
