#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin

echo '--- make /opt/homebrew/bin visible to non-interactive ssh shells'
if ! grep -q 'opt/homebrew/bin' ~/.zshenv 2>/dev/null; then
  printf '\n# Homebrew binaries for non-interactive shells (ssh, scripts)\nexport PATH="/opt/homebrew/bin:$PATH"\n' >> ~/.zshenv
fi
cat ~/.zshenv

echo '--- make renew-cert.sh independent of the caller PATH'
if ! grep -q '^export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin' ~/stoat/renew-cert.sh; then
  tmp=$(mktemp)
  # insert right after the shebang
  awk 'NR==1{print; print "export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"; next} {print}' \
    ~/stoat/renew-cert.sh > "$tmp"
  mv "$tmp" ~/stoat/renew-cert.sh
  chmod +x ~/stoat/renew-cert.sh
fi
head -5 ~/stoat/renew-cert.sh
