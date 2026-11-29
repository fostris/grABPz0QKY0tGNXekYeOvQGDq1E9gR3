#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '=== devices that were in the room (client info only)'
docker logs stoat-livekit-1 --since 3h 2>&1 \
  | grep -oE '"participant": "01M8[A-Z0-9]+"[^}]*"clientInfo": \{"sdk": "[^"]*", "version": "[^"]*", "protocol": [0-9]+, "os": "[^"]*", "osVersion": "[^"]*", "deviceModel": "[^"]*", "browser": "[^"]*", "browserVersion": "[^"]*"' \
  | sed -E 's/"participant": "(01M8[A-Z0-9]+)".*"os": "([^"]*)".*"browser": "([^"]*)", "browserVersion": "([^"]*)".*/\1  os=\2 browser=\3 \4/' \
  | sort -u | head -10

echo
echo '=== tracks published as SCREEN_SHARE'
docker logs stoat-livekit-1 --since 3h 2>&1 \
  | grep 'source": "SCREEN_SHARE"' \
  | grep -oE '"trackID": "TR_[A-Za-z0-9]+"|"width": [0-9]+|"height": [0-9]+|"mimeType": "video/[A-Z0-9]+"' \
  | paste - - - - 2>/dev/null | sort -u | head -5

echo
echo '=== screen-share stream health'
docker logs stoat-livekit-1 --since 3h 2>&1 \
  | grep -oE '"stream": "screen"[^}]*' | head -2
docker logs stoat-livekit-1 --since 3h 2>&1 \
  | grep 'grow bucket' | grep -oE '"frameRate": [0-9.]+|"bitrate": [0-9.]+|"packetsLost": [0-9]+|"frames": [0-9]+' | tail -8
