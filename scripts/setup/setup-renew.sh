#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- install launchd job for certificate renewal'
sed "s/YOURNAME/$(whoami)/g" scripts/setup/org.stoat.certbot.plist > "$HOME/Library/LaunchAgents/org.stoat.certbot.plist"
launchctl bootout "gui/$(id -u)/org.stoat.certbot" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/org.stoat.certbot.plist" 2>&1
launchctl list | grep -i stoat || echo 'job not listed'

echo '--- colima autostart agent'
ls -la "$HOME/Library/LaunchAgents" | grep -i colima
launchctl list | grep -i colima || echo 'colima job not loaded (it still starts via Brew/Login Items?)'

echo '--- run renew-cert.sh once (nothing should be due before 2027-01-26)'
timeout 180 scripts/certs/renew-cert.sh 2>&1 | tail -12
echo "renew exit=$?"

echo '--- certificate dates'
openssl x509 -in certs/live/mystoat53382472.duckdns.org/fullchain.pem -noout -dates
