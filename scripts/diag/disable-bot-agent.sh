#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

UID_NUM=$(id -u)

echo '--- stopping the launchd python bot as well'
launchctl bootout "gui/$UID_NUM/com.warehouse.bot" 2>&1 || true
launchctl disable "gui/$UID_NUM/com.warehouse.bot"

sleep 2
echo '--- launchd state'
launchctl list | grep -i warehouse || echo 'not loaded'
launchctl print-disabled "gui/$UID_NUM" 2>/dev/null | grep -i warehouse || true

echo '--- processes'
ps aux | grep -iE 'warehouse/bot.py|jarvis' | grep -v grep || echo 'no bot processes'

echo '--- containers'
docker ps -a --format '{{.Names}}\t{{.Status}}' | grep -E 'caddy|jarvis|warehouse' || true
echo '--- port 80'
lsof -nP -iTCP:80 -sTCP:LISTEN 2>/dev/null | tail -n +2 || echo 'free'
