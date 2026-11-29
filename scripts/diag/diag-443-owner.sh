#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- netstat: anything on 443'
netstat -anv -p tcp 2>/dev/null | awk 'NR==1 || $4 ~ /\.443$/' | head -20
echo '--- lsof: all sockets on 443'
lsof -nP -iTCP:443 2>/dev/null | head -20
echo '--- sockets all protocols on 443'
lsof -nP -i:443 2>/dev/null | head -20
echo '--- who listens on 443 per enhanced netstat (macOS)'
netstat -anv 2>/dev/null | grep -E '\.443 ' | head -10
