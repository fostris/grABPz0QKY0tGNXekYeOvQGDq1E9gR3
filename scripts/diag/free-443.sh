#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale

echo '--- reset tailscale serve'
"$TS" serve reset 2>&1
"$TS" serve status 2>&1 | head -5

sleep 2
echo '--- 443 on the host now'
netstat -anv -p tcp 2>/dev/null | awk '$4 ~ /\.443$/ {print "listener:", $4}' | head -5
python3 -c "import socket;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('0.0.0.0',443));print('bind 443: free');s.close()"

echo '--- nudge colima to retry the forward (recreate caddy)'
docker compose up -d --pull never --force-recreate caddy 2>&1 | tail -3
sleep 8
echo '--- listeners 443 after recreate'
lsof -nP -iTCP:443 -sTCP:LISTEN 2>/dev/null | tail -n +2
echo '--- probes'
nc -zv -w 3 127.0.0.1 443 2>&1 | tail -1
