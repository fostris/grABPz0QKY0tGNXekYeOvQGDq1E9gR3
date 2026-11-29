#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- colima autostart agent content'
cat "$HOME/Library/LaunchAgents/com.colima.autostart.plist"

echo '--- colima status right now (is the daemon actually running through it?)'
colima status 2>&1 | tail -3

echo '--- run renew-cert.sh (no timeout binary on macOS)'
scripts/certs/renew-cert.sh 2>&1 | tail -15
