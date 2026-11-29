#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

for s in Ethernet Wi-Fi; do
  echo "== $s"
  networksetup -getinfo "$s" 2>/dev/null | grep -E 'IP address|Subnet|Router|Manual|DHCP'
done
echo '--- default route'
route -n get default 2>/dev/null | head -6
echo '--- interfaces'
for i in en0 en1; do
  echo "== $i"
  ifconfig "$i" 2>/dev/null | grep -E 'inet |ether'
done
