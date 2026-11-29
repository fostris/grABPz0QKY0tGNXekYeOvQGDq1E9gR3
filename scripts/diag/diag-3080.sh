#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- is the tailscale serve target (127.0.0.1:3080) alive?'
curl -s -m 5 -o /dev/null -w 'code=%{http_code}\n' http://127.0.0.1:3080/ 2>&1
lsof -nP -iTCP:3080 -sTCP:LISTEN 2>/dev/null | tail -n +2
echo '--- is 8443 free (fallback plan: publish caddy as 8443 on the host)?'
python3 - <<'PY'
import socket
for port in (8443, 8080, 4430):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("0.0.0.0", port)); print(f"bind {port}: free")
    except OSError as e:
        print(f"bind {port}: busy ({e.errno})")
    finally:
        s.close()
PY
