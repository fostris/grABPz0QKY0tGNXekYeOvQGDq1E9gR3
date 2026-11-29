#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- all ssh forward listeners on the host'
lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -E '^ssh' | head -30
echo '--- colima log tail'
tail -40 ~/.colima/_lima/colima/ha.stderr.log 2>/dev/null
echo '--- any 443 mentions in colima logs'
grep -riE ':443|port 443|443/tcp' ~/.colima/_lima/colima/*.log 2>/dev/null | tail -10
echo '--- gvproxy / lima processes'
ps aux | grep -iE 'gvproxy|limactl|colima' | grep -v grep | awk '{print $2, $11, $12, $13}' | head
