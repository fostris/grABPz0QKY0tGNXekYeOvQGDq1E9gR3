#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
c() { curl -sk -m 10 --resolve "$D:443:127.0.0.1" "$@"; }
echo "=== push worker asset"
c -o /dev/null -w 'pushWorker=%{http_code}\n' "https://$D/assets/pushWorker-DcKaroYY.js"
echo "=== pushd state"
docker ps --filter name=stoat-pushd-1 --format '{{.Status}}'
docker logs stoat-pushd-1 --tail 40 2>&1 | grep -iE 'panic|error|vapid|consuming' | tail -6
