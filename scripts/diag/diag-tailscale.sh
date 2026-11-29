#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

TS=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
echo "cli: $TS"
echo '--- status'
"$TS" status 2>&1 | head -8
echo '--- serve status'
"$TS" serve status 2>&1 | head -20
echo '--- funnel status'
"$TS" funnel status 2>&1 | head -20
echo '--- https?'
"$TS" cert --help >/dev/null 2>&1 && echo 'cert subcommand available'
echo '--- listening 443 owner (netstat)'
netstat -anv -p tcp 2>/dev/null | awk '$4 ~ /\.443$/ {print $4, $NF}' | head -5
