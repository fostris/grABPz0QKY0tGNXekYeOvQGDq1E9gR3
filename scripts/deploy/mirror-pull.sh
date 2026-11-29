#!/bin/bash
# Docker Hub (auth.docker.io) is unreliable from this network, but Google's
# official pull-through mirror works. Pull through the mirror and retag with
# the names compose expects, so nothing else has to change.
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

set -euo pipefail

pull_via_mirror() {
  local src="$1" dst="$2"
  echo "== $dst"
  docker pull "mirror.gcr.io/$src" >/dev/null
  docker tag "mirror.gcr.io/$src" "$dst"
}

pull_via_mirror library/mongo:8               docker.io/library/mongo:8
pull_via_mirror valkey/valkey:9-alpine        docker.io/valkey/valkey:9-alpine
pull_via_mirror library/rabbitmq:4            docker.io/library/rabbitmq:4
pull_via_mirror pgsty/silo                    docker.io/pgsty/silo
pull_via_mirror library/caddy                 docker.io/library/caddy
pull_via_mirror pgsty/mc                      docker.io/pgsty/mc
pull_via_mirror certbot/certbot                docker.io/certbot/certbot

echo '--- local images now'
docker images --format '{{.Repository}}:{{.Tag}}' | grep -E 'mongo|valkey|rabbitmq|pgsty|caddy|certbot' | sort
