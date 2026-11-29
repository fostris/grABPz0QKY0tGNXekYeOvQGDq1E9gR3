#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

set -e

echo '--- where the dead projects live'
docker inspect caddy --format 'spacebar-stack: {{index .Config.Labels "com.docker.compose.project.working_dir"}}'
docker inspect jarvis_twin_bot --format 'chat-bots: {{index .Config.Labels "com.docker.compose.project.working_dir"}}'

echo '--- disabling autostart'
docker update --restart=no caddy jarvis_twin_bot warehouse_bot >/dev/null
echo 'restart policies now:'
docker inspect caddy jarvis_twin_bot warehouse_bot --format '{{.Name}} {{.HostConfig.RestartPolicy.Name}}'

echo '--- stopping'
docker stop caddy jarvis_twin_bot warehouse_bot

sleep 3
echo '--- port 80 now'
if lsof -nP -iTCP:80 -sTCP:LISTEN >/dev/null 2>&1; then
  lsof -nP -iTCP:80 -sTCP:LISTEN | tail -n +2
else
  echo 'free'
fi

echo '--- still running from the dead projects'
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'caddy|jarvis|warehouse|rabbitmq' || echo 'none of caddy/jarvis/warehouse; (rabbitmq is still up)'
