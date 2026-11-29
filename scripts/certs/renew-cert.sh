#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

# Renew the Let's Encrypt certificate from inside a container, then restart
# Caddy and LiveKit so they pick up the new files.
#
# Installed by scripts/setup/setup-renew.sh as a launchd job: ~/Library/LaunchAgents/org.stoat.certbot.plist
set -euo pipefail

mkdir -p certbot-logs

# certs/live/*/fullchain.pem is a symlink into certs/archive, so compare the
# mtime of the real file before and after (stat -L follows the link).
CERT_LINK=$(ls certs/live/*/fullchain.pem 2>/dev/null | head -1)
BEFORE=$(stat -L -f %m "$CERT_LINK" 2>/dev/null || echo 0)

docker run --rm \
  -v "$PWD/certs:/etc/letsencrypt" \
  -v "$PWD/acme:/var/www/acme" \
  -v "$PWD/certbot-logs:/var/log/letsencrypt" \
  certbot/certbot renew --webroot -w /var/www/acme --non-interactive

AFTER=$(stat -L -f %m "$CERT_LINK" 2>/dev/null || echo 0)

# certbot exits 0 even when nothing was due; restart only if the file changed.
if [ "$AFTER" != "$BEFORE" ]; then
  echo "certificate renewed: restarting caddy and livekit"
  docker compose restart caddy livekit
else
  echo "nothing to renew"
fi
