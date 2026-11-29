#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '=== livekit: participants and tracks (last 200 lines)'
docker logs stoat-livekit-1 --tail 200 2>&1 | grep -iE 'participant|track|publish|mute|screen|error|warn' | tail -40

echo
echo '=== who owns the exposed ports'
docker inspect pentest-copilot-redis-1 pentest-copilot-mongodb-1 kali --format \
  '{{.Name}}
  image={{.Config.Image}}
  project={{index .Config.Labels "com.docker.compose.project"}}
  workdir={{index .Config.Labels "com.docker.compose.project.working_dir"}}
  service={{index .Config.Labels "com.docker.compose.service"}}
  restart={{.HostConfig.RestartPolicy.Name}}
  ports={{json .HostConfig.PortBindings}}' 2>&1

echo
echo '=== mounts of kali (is state inside the container or in volumes?)'
docker inspect kali --format '{{range .Mounts}}{{.Type}} {{.Name}}{{.Source}} -> {{.Destination}} ({{.Mode}}){{"\n"}}{{end}}' 2>&1
echo '--- image of kali and when built'
docker inspect kali --format 'image_id={{.Image}} created={{.Created}}' 2>&1
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}}' | grep -i kali | head -5
