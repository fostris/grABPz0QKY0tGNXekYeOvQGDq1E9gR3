#!/bin/bash
# Block LAN access to host dev UIs and Apple Remote Desktop with a pf anchor.
# Loopback and Tailscale stay allowed. Run with sudo.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "run with sudo" >&2
    exit 1
fi

ANCHOR=/etc/pf.anchors/stoat-lan
CONF=/etc/pf.conf
PLIST=/Library/LaunchDaemons/org.stoat.firewall.plist
STAMP=$(date +%Y%m%d-%H%M)

mkdir -p /etc/pf.anchors
cp -p "$CONF" "$CONF.bak-stoat-$STAMP"
if [ -f "$ANCHOR" ]; then
    cp -p "$ANCHOR" "$ANCHOR.bak-$STAMP"
fi

cat > "$ANCHOR" <<'EOF'
# Stoat: block LAN access to dev UIs, Apple Remote Desktop and Syncthing
# local discovery. Loopback and Tailscale stay allowed.
pass in quick on lo0 all
pass in quick from 100.64.0.0/10 to any
pass in quick from fd7a:115c:a1e0::/48 to any
block in quick proto tcp from any to any port { 3000, 7000, 8000, 8890, 3283 }
block in quick proto udp from any to any port { 3283, 21027 }
EOF
chmod 644 "$ANCHOR"

if ! grep -q 'anchor "stoat-lan"' "$CONF"; then
    python3 - "$CONF" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
s = p.read_text()
block = (
    '# Stoat: LAN block for dev UIs and ARD\n'
    'anchor "stoat-lan"\n'
    'load anchor "stoat-lan" from "/etc/pf.anchors/stoat-lan"\n'
)
marker = 'dummynet-anchor "com.apple/*"\n'
if marker not in s:
    raise SystemExit('dummynet-anchor marker not found')
p.write_text(s.replace(marker, marker + block, 1))
PY
fi

cat > "$PLIST" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>org.stoat.firewall</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>/sbin/pfctl -f /etc/pf.conf; /sbin/pfctl -E || true</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/var/log/stoat-firewall.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/stoat-firewall.err.log</string>
</dict>
</plist>
EOF
chmod 644 "$PLIST"
chown root:wheel "$PLIST"

/sbin/pfctl -n -f "$CONF"
/sbin/pfctl -f "$CONF"
/sbin/pfctl -E 2>&1 || true

launchctl bootout system/org.stoat.firewall 2>/dev/null || true
launchctl bootstrap system "$PLIST"
launchctl enable system/org.stoat.firewall 2>/dev/null || true

echo "--- stoat-lan rules ---"
/sbin/pfctl -a stoat-lan -s rules
