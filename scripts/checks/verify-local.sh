#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- containers'
docker compose ps --format '{{.Name}}  {{.Status}}'

echo
echo '--- local https check'
# -H 'Host: ...' is not enough for HTTPS: Caddy needs the real SNI, so pin the
# domain to loopback with --resolve instead of connecting to https://127.0.0.1.
D=$(sed -n 's/^STOAT_DOMAIN=//p' .env 2>/dev/null | head -1)
D=${D:-mystoat53382472.duckdns.org}
c() { curl -sk -m 15 --resolve "$D:443:127.0.0.1" "$@"; }
c "https://$D/api/" -o /tmp/api.json -w 'api=%{http_code}\n'
head -c 200 /tmp/api.json; echo
c "https://$D/.well-known/stoat" -o /dev/null -w 'wellknown=%{http_code}\n'
c "https://$D/" -o /dev/null -w 'root=%{http_code}\n'

echo
echo '--- caddy log'
docker logs stoat-caddy-1 --since 5m 2>&1 | tail -20

echo
echo '--- api log (errors)'
docker logs stoat-api-1 --since 5m 2>&1 | grep -iE 'error|warn|panic' | tail -10 || echo 'no errors'

echo
echo '--- db sanity: users/channels'
docker compose exec -T database mongosh --quiet revolt --eval 'print("users="+db.users.countDocuments({})); print("servers="+db.servers.countDocuments({})); print("channels="+db.channels.countDocuments({})); print("messages="+db.messages.countDocuments({}))' 2>&1
