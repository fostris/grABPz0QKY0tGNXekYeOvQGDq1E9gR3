#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
cd "$HOME/stoat" || exit 1

docker compose up -d --pull never 2>&1 | tail -25
echo '--- waiting for the database'
for i in $(seq 1 60); do
  if docker compose exec -T database mongosh --quiet --eval 'db.runCommand({ping:1}).ok' 2>/dev/null | grep -q 1; then
    echo 'database is up'
    break
  fi
  sleep 2
done
echo
docker compose ps --format '{{.Name}}\t{{.Status}}'
