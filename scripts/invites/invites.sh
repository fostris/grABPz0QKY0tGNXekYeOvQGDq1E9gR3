#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo "=== registration config"
grep -n -A4 '^\[api.registration\]' Revolt.toml

echo
echo "=== account invites"
docker compose exec -T database mongosh --quiet revolt --eval '
print("count=" + db.account_invites.countDocuments({}));
db.account_invites.find().limit(5).toArray().forEach(d => print(JSON.stringify(d)));
' 2>&1 | grep -v '^$'

echo
echo "=== collections that look invite-related"
docker compose exec -T database mongosh --quiet revolt --eval '
db.getCollectionNames().filter(n => /invite|join/i.test(n)).forEach(n => print(n));
' 2>&1 | grep -v '^$'

echo
echo "=== how the api validator expects an invite document"
docker compose exec -T api sh -lc 'grep -rn "account_invites" /app 2>/dev/null | head -5' 2>&1
