#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- restored files'
ls -la | head -15
echo '--- volumes'
docker volume ls | grep stoat || echo 'no stoat volumes'
echo '--- images present'
docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^(mongo|caddy|rabbitmq|valkey|pgsty|ghcr.io/stoatchat)' | sort

echo '--- pulling (attempt with retries)'
for i in 1 2 3; do
  echo "attempt $i"
  if docker compose pull 2>&1 | tail -12; then :; fi
  if docker image inspect mongo:8 >/dev/null 2>&1 && docker image inspect caddy:latest >/dev/null 2>&1; then
    echo 'core images present'
    break
  fi
  sleep 3
done
