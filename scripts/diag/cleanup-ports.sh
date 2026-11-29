#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

set -uo pipefail

BK="$ROOT/backup/containers-$(date +%Y%m%d-%H%M)"
mkdir -p "$BK"

echo '=== 1. rabbitmq from the dead spacebar-stack'
docker inspect rabbitmq --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null
docker update --restart=no rabbitmq >/dev/null 2>&1
docker stop rabbitmq >/dev/null 2>&1
docker ps -a --format '{{.Names}}\t{{.Status}}' | grep -E '^(caddy|rabbitmq|jarvis_twin_bot|warehouse_bot)\b' || true

echo
echo '=== 2. saving current configs for rollback'
for c in pentest-copilot-redis-1 pentest-copilot-mongodb-1 kali pentest-copilot-frontend-1; do
  docker inspect "$c" > "$BK/$c.json" 2>/dev/null && echo "saved $c"
done

echo
echo '=== 3. redis (6379 -> localhost only)'
if docker inspect pentest-copilot-redis-1 >/dev/null 2>&1; then
  docker stop pentest-copilot-redis-1 >/dev/null
  docker rm pentest-copilot-redis-1 >/dev/null
fi
docker run -d --name pentest-copilot-redis-1 \
  --network pentest-copilot_default --network-alias redis \
  --restart always \
  -p 127.0.0.1:6379:6379 \
  -v pentest-copilot_redis-data:/data \
  --label com.docker.compose.project=pentest-copilot \
  --label com.docker.compose.service=redis \
  redis:latest >/dev/null && echo 'redis: recreated'

echo
echo '=== 4. mongodb (27017 -> localhost only)'
if docker inspect pentest-copilot-mongodb-1 >/dev/null 2>&1; then
  docker stop pentest-copilot-mongodb-1 >/dev/null
  docker rm pentest-copilot-mongodb-1 >/dev/null
fi
docker run -d --name pentest-copilot-mongodb-1 \
  --network pentest-copilot_default --network-alias mongodb \
  --restart always \
  -p 127.0.0.1:27017:27017 \
  -v pentest-copilot_mongodb-data:/data/db \
  --label com.docker.compose.project=pentest-copilot \
  --label com.docker.compose.service=mongodb \
  mongo:latest >/dev/null && echo 'mongodb: recreated'

echo
echo '=== 5. kali (5901 VNC and 1194/udp OpenVPN -> localhost only)'
if docker inspect kali >/dev/null 2>&1; then
  docker stop kali >/dev/null
  docker rm kali >/dev/null
fi
docker run -d --name kali \
  --network pentest-copilot_default --network-alias kali \
  --privileged --restart unless-stopped \
  -p 127.0.0.1:5901:5901 \
  -p 127.0.0.1:1194:1194/udp \
  -p 4200:4200 -p 9020:9020 -p 4242:22 \
  -v $HOME/projects/pentest-copilot/kali-data:/kali-data \
  --health-cmd 'bash -c "</dev/tcp/localhost/22"' \
  --health-interval 5s --health-timeout 3s --health-start-period 10s --health-retries 10 \
  --label com.docker.compose.project=pentest-copilot \
  --label com.docker.compose.service=kali \
  pentest-copilot-kali:latest >/dev/null && echo 'kali: recreated'

echo
echo '=== 6. giving the services a few seconds'
sleep 12
docker ps --format '{{.Names}}\t{{.Status}}' | grep -E 'redis|mongo|kali|frontend'

echo
echo '=== 7. host-side bindings (127.0.0.1 = not on the LAN)'
docker ps --format '{{.Names}}' | while read -r n; do
  docker port "$n" 2>/dev/null | sed "s|^|$n  |"
done | grep -vE '^$'
