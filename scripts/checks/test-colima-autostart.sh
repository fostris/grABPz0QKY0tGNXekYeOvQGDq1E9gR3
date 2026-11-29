#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- script content'
cat /opt/homebrew/bin/colima-autostart.sh
echo '--- run it now to see the real exit code'
/bin/bash /opt/homebrew/bin/colima-autostart.sh; echo "exit=$?"
echo '--- launchd state after'
launchctl list | grep -i colima
