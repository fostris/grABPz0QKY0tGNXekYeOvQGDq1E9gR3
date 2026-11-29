#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

U=https://static.stoat.chat/emoji

echo "=== fluent-3d now (3 tries each, 8s cap)"
for cp in 1f600 1f44d 2764-fe0f; do
  printf '%-12s' "$cp"
  for i in 1 2 3; do
    printf ' %s' "$(curl -4 -s -o /dev/null -w '%{http_code}/%{size_download}' -m 8 "$U/fluent-3d/$cp.svg?v=1")"
  done
  echo
done

echo
echo "=== size vs success (pack/most common emoji)"
for p in twemoji fluent-flat noto mutant fluent-color fluent-3d; do
  printf '%-13s' "$p"
  for cp in 1f600 1f469 1f9d1 1f680; do
    r=$(curl -4 -s -o /dev/null -w '%{http_code}/%{size_download}' -m 8 "$U/$p/$cp.svg?v=1")
    printf ' %s=%s' "$cp" "$r"
  done
  echo
done
