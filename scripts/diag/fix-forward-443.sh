#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- can we bind 443 on the host at all?'
python3 - <<'PY'
import socket
for port in (443, 80):
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("0.0.0.0", port)); print(f"bind {port}: ok")
    except OSError as e:
        print(f"bind {port}: {e}")
    finally:
        s.close()
PY

echo '--- manual ssh forward attempt (verbose)'
/usr/bin/ssh -F /dev/null \
  -o IdentityFile="$HOME/.colima/_lima/_config/user" \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o NoHostAuthenticationForLocalhost=yes -o PreferredAuthentications=publickey \
  -o Compression=no -o BatchMode=yes -o IdentitiesOnly=yes -o GSSAPIAuthentication=no \
  -o Ciphers="^aes128-gcm@openssh.com,aes256-gcm@openssh.com" -o User="$(whoami)" \
  -o ControlMaster=auto -o ControlPath="$HOME/.colima/_lima/colima/ssh.sock" \
  -o ControlPersist=yes -T -O forward -L 0.0.0.0:443:0.0.0.0:443 -N -f -p 58728 127.0.0.1 2>&1 | tail -5
echo "exit=$?"

sleep 1
echo '--- listeners on 443 now'
lsof -nP -iTCP:443 -sTCP:LISTEN 2>/dev/null | tail -n +2
echo '--- probe'
nc -zv -w 2 127.0.0.1 443 2>&1 | tail -1
