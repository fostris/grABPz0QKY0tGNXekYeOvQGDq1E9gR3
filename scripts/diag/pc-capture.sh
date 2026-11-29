#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo "--- sudo?"
sudo -n true 2>&1 && echo "passwordless sudo: yes" || echo "passwordless sudo: no"
echo "--- caddy published ports"
docker compose port caddy 443 2>&1
docker compose port caddy 80 2>&1
echo "--- who owns 443 (lsof)"
sudo -n lsof -nP -iTCP:443 -sTCP:LISTEN 2>/dev/null | head -6
echo "--- that ssh process"
sudo -n ps -p 50560 -o pid,ppid,user,command 2>/dev/null | head -3
echo "--- capture 12s on 443 (run PC curl now)"
sudo -n tcpdump -i en0 -n -c 60 -w /tmp/pc443.pcap 'tcp port 443' 2>/dev/null &
TD=$!
sleep 12
sudo -n kill $TD 2>/dev/null
sudo -n tcpdump -r /tmp/pc443.pcap -n 2>/dev/null | grep -E "192\.168\.0\.(14|1)\." | head -20
echo "--- summary by host"
sudo -n tcpdump -r /tmp/pc443.pcap -n 2>/dev/null | awk '{print $3, "->", $5}' | sort | uniq -c | sort -rn | head -10
