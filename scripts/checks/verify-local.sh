#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- containers'
docker compose ps --format '{{.Name}}  {{.Status}}'

echo
echo '--- local https check'
curl -sk -m 15 -H 'Host: mystoat53382472.duckdns.org' https://127.0.0.1/api/ -o /tmp/api.json -w 'api=%{http_code}\n'
head -c 200 /tmp/api.json; echo
curl -sk -m 15 -H 'Host: mystoat53382472.duckdns.org' https://127.0.0.1/.well-known/stoat -w '\nwellknown=%{http_code}\n'
curl -sk -m 15 -o /dev/null -H 'Host: mystoat53382472.duckdns.org' https://127.0.0.1/ -w 'root=%{http_code}\n'

echo
echo '--- caddy log'
docker logs stoat-caddy-1 --since 5m 2>&1 | tail -20

echo
echo '--- api log (errors)'
docker logs stoat-api-1 --since 5m 2>&1 | grep -iE 'error|warn|panic' | tail -10 || echo 'no errors'

echo
echo '--- db sanity: users/channels'
docker compose exec -T database mongosh --quiet revolt --eval 'print("users="+db.users.countDocuments({})); print("servers="+db.servers.countDocuments({})); print("channels="+db.channels.countDocuments({})); print("messages="+db.messages.countDocuments({}))' 2>&1
