#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '=== compose files mentioning pentest-copilot'
find "$HOME" -maxdepth 5 \( -name 'docker-compose*.y*ml' -o -name 'compose*.y*ml' \) 2>/dev/null | head -20
echo
echo '=== grep for the project name'
grep -rl --include='*.yml' --include='*.yaml' -e 'pentest-copilot' -e 'pentest_copilot' "$HOME" 2>/dev/null | head -10
echo
echo '=== full config of kali (so we can recreate if needed)'
docker inspect kali --format '{{json .Config}}' | head -c 1500
echo
echo '=== kali host config'
docker inspect kali --format '{{json .HostConfig}}' | head -c 1200
