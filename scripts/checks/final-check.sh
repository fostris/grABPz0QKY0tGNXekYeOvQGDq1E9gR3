#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- data on the Mac (authoritative copy)'
docker compose exec -T database mongosh --quiet revolt --eval '
print("users="+db.users.countDocuments({}));
print("servers="+db.servers.countDocuments({}));
print("channels="+db.channels.countDocuments({}));
print("messages="+db.messages.countDocuments({}));
print("attachments_files="+db.attachments.countDocuments({}));
' 2>&1
echo '--- network interface in use'
route -n get default 2>/dev/null | grep -E 'interface'
IF=$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')
echo "iface=$IF"
ifconfig "$IF" 2>/dev/null | grep -E 'inet |ether'
