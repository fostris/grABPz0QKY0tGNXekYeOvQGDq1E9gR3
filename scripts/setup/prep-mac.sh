#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- install compose plugin link'
mkdir -p ~/.docker/cli-plugins
ln -sf /opt/homebrew/bin/docker-compose ~/.docker/cli-plugins/docker-compose
ls -la ~/.docker/cli-plugins
docker compose version

echo '--- free space inside the Colima VM'
docker run --rm alpine:3 df -h / | tail -2

echo '--- spacebar leftovers'
docker inspect caddy --format 'project={{index .Config.Labels "com.docker.compose.project"}} service={{index .Config.Labels "com.docker.compose.service"}}' 2>&1
docker ps -a --filter label=com.docker.compose.project=spacebar-stack --format '{{.Names}} {{.Status}}' 2>&1
ls -la ~/spacebar-stack 2>&1 | head -12
