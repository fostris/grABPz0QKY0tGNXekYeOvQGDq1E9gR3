#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- does the autostart script exist?'
ls -la /opt/homebrew/bin/colima-autostart.sh 2>&1
echo '--- agent logs'
tail -20 /tmp/colima.err 2>&1; echo '...'; tail -10 /tmp/colima.log 2>&1
echo '--- brew services'
brew services list 2>&1 | head -10
echo '--- brew services man colima?'
ls -la "$HOME/Library/LaunchAgents" | grep -iE 'colima|homebrew'
