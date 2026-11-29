#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

for c in pentest-copilot-redis-1 pentest-copilot-mongodb-1 kali; do
  echo "=== $c"
  docker inspect "$c" --format 'cmd={{json .Config.Cmd}}
entrypoint={{json .Config.Entrypoint}}
env={{json .Config.Env}}
user={{.Config.User}}
health={{json .Config.Healthcheck}}
workdir={{.Config.WorkingDir}}
tty={{.Config.Tty}} openstdin={{.Config.OpenStdin}}
networks={{range $k,$v := .NetworkSettings.Networks}}{{$k}}(aliases:{{$v.Aliases}}) {{end}}
labels_project={{index .Config.Labels "com.docker.compose.project"}}
'
done
echo '=== networks'
docker network ls | grep pentest
