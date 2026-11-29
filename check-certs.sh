#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
cd "$HOME/stoat" || exit 1

echo '--- current Caddyfile tls line (should be /certs/...)'
grep -n 'tls ' Caddyfile
echo '--- livekit cert lines'
grep -n 'cert_file\|key_file\|port_range_end' livekit.yml
echo '--- certs on disk'
ls -l certs/live/*/ | head
echo '--- renewal config'
grep -E 'webroot_path|renew_hook|^cert' certs/renewal/*.conf 2>&1
