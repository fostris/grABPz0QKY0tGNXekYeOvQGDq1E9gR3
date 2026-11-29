#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- restart policies'
docker inspect jarvis_twin_bot warehouse_bot caddy rabbitmq --format '{{.Name}} restart={{.HostConfig.RestartPolicy.Name}} project={{index .Config.Labels "com.docker.compose.project"}}' 2>&1

echo '--- launchd agents mentioning the bots'
grep -l -iE 'jarvis|warehouse|chat-bots' ~/Library/LaunchAgents/*.plist 2>/dev/null || echo none

echo '--- who starts them'
for f in $(grep -l -iE 'jarvis|warehouse|chat-bots' ~/Library/LaunchAgents/*.plist 2>/dev/null); do
  echo "== $f"
  grep -E 'string|Program' "$f" | head -12
done

echo '--- containers logs tail (why restarting)'
docker logs --tail 5 jarvis_twin_bot 2>&1 | tail -5
echo '..'
docker logs --tail 5 warehouse_bot 2>&1 | tail -5

echo '--- port 80 before'
lsof -nP -iTCP:80 -sTCP:LISTEN 2>/dev/null | tail -n +2
