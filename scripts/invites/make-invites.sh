#!/bin/bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

echo "=== captcha / shield settings (a captcha would block friends)"
grep -n -A4 -iE '^\[api\.security|hcaptcha|shield' Revolt.toml | head -20
echo "(empty above = captcha not configured)"

echo
echo "=== generating 8 single-use codes"
gen() {
  local raw
  raw=$(head -c 64 /dev/urandom | base64 | tr -dc 'abcdefghjkmnpqrstuvwxyz23456789' | head -c 12)
  printf '%s-%s-%s' "${raw:0:4}" "${raw:4:4}" "${raw:8:4}"
}
CODES=()
for _ in $(seq 8); do CODES+=("$(gen)"); done

JS='/tmp/invites.js'
: > "$JS"
printf 'const codes = [' >> "$JS"
for c in "${CODES[@]}"; do printf '"%s",' "$c" >> "$JS"; done
printf '];\n' >> "$JS"
printf 'codes.forEach(c => db.account_invites.insertOne({_id: c, used: false, claimed_by: null, uses: 0, max_uses: 1, created_at: new Date(), note: "scripts/invites"}));\n' >> "$JS"
printf 'print("total=" + db.account_invites.countDocuments({}));\n' >> "$JS"

docker compose exec -T database mongosh --quiet revolt < "$JS" 2>&1 | grep -v '^$'

echo
echo "=== stored invites"
docker compose exec -T database mongosh --quiet revolt --eval '
db.account_invites.find().toArray().forEach(d => print(d._id + "  used=" + d.used));
' 2>&1 | grep -v '^$'

echo
echo "=== plain list for copy-paste"
printf '%s\n' "${CODES[@]}"
