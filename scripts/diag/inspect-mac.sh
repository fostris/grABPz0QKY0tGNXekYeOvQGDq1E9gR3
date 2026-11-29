#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- docker compose availability'
ls -la ~/.docker/cli-plugins 2>&1
ls -la /opt/homebrew/lib/docker/cli-plugins 2>&1
command -v docker-compose || echo 'no docker-compose binary'
docker compose version 2>&1 | head -2

echo '--- existing caddy container'
docker inspect caddy --format '{{.Name}} image={{.Config.Image}} created={{.Created}} ports={{json .HostConfig.PortBindings}}' 2>&1
docker inspect caddy --format '{{range .Mounts}}{{.Type}} {{.Source}} -> {{.Destination}}{{"\n"}}{{end}}' 2>&1
echo '--- caddy Caddyfile (if mounted)'
docker exec caddy sh -c 'cat /etc/caddy/Caddyfile' 2>&1 | head -40

echo '--- leftover stoat/spacebar files'
ls -la "$ROOT" 2>&1 | head -5
ls -la ~ | grep -iE 'stoat|spacebar' || echo 'none in home'

echo '--- ports that Stoat needs'
for p in 80 443 7881 5349; do
  printf '%s: ' "$p"
  lsof -nP -iTCP:$p -sTCP:LISTEN 2>/dev/null | tail -n +2 | awk '{print $1"/"$2}' | tr '\n' ' '
  echo
done

echo '--- disk'
df -h / | tail -1
docker system df 2>&1 | head -5
