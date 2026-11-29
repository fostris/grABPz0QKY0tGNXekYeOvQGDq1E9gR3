#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

for u in \
  https://auth.docker.io/token \
  https://registry-1.docker.io/v2/ \
  https://mirror.gcr.io/v2/ \
  https://dockerhub.timeweb.cloud/v2/ \
  https://ghcr.io/v2/ ; do
  printf '%-42s ' "$u"
  curl -sS -o /dev/null -m 10 -w '%{http_code} %{time_total}s\n' "$u" 2>&1 | tail -1
done

echo '--- try pulling mongo through mirror.gcr.io'
docker pull mirror.gcr.io/library/mongo:8 2>&1 | tail -3
