#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo '--- make /opt/homebrew/bin visible to non-interactive ssh shells'
if ! grep -q 'opt/homebrew/bin' ~/.zshenv 2>/dev/null; then
  printf '\n# Homebrew binaries for non-interactive shells (ssh, scripts)\nexport PATH="/opt/homebrew/bin:$PATH"\n' >> ~/.zshenv
fi
cat ~/.zshenv

echo '--- make renew-cert.sh independent of the caller PATH'
if ! grep -q '^export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin' "$ROOT/scripts/certs/renew-cert.sh"; then
  tmp=$(mktemp)
  # insert right after the shebang
  awk 'NR==1{print; print "export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"; next} {print}' \
    "$ROOT/scripts/certs/renew-cert.sh" > "$tmp"
  mv "$tmp" "$ROOT/scripts/certs/renew-cert.sh"
  chmod +x "$ROOT/scripts/certs/renew-cert.sh"
fi
head -5 "$ROOT/scripts/certs/renew-cert.sh"
