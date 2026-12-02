#!/bin/bash
# Регулярная проверка периметра и гигиены стенда.
# Пишет отчёт в logs/audits/audit-YYYYMMDD.txt.
# Алерт в Telegram — только по новым замечаниям (сверка с baseline.txt).
# Использование: security-audit.sh [--accept]  (--accept запомнить текущие замечания как известные)
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
AUDIT_DIR="$ROOT/logs/audits"
BASELINE="$AUDIT_DIR/baseline.txt"
mkdir -p "$AUDIT_DIR"
OUT="$AUDIT_DIR/audit-$(date +%Y%m%d).txt"
findings=""

note() { echo "$*" | tee -a "$OUT"; }
fail() { note "  FAIL: $*"; findings="${findings}$1"$'\n'; }

: > "$OUT"
note "=== аудит $(date '+%Y-%m-%d %H:%M') ==="

note "== публикуемые порты контейнеров Stoat"
PFILE=$(mktemp)
docker ps --format '{{.Names}}|{{.Ports}}' 2>/dev/null | grep '^stoat-' > "$PFILE" || true
while IFS='|' read -r name ports; do
  [ -n "$ports" ] || continue
  bindings=$(printf '%s' "$ports" | tr ',' '\n' | sed 's/^ *//' | grep -E '^(0\.0\.0\.0|\[::\])')
  [ -n "$bindings" ] || continue
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    note "  $name: $b"
    case "$b" in
      *:80-*|*:443-*) : ;;
      *7881*|*5349*|*3478*|*51000-51020*) : ;;
      *) fail "$name публикует $b на все интерфейсы" ;;
    esac
  done <<EOF
$bindings
EOF
done < "$PFILE"
rm -f "$PFILE"

note ""
note "== HTTP-заголовки"
h=$(curl -s -m 15 -D - -o /dev/null "https://$D/")
for hdr in strict-transport-security x-content-type-options x-frame-options referrer-policy permissions-policy cross-origin-opener-policy content-security-policy; do
  if echo "$h" | grep -qi "^$hdr:"; then note "  ok: $hdr"; else fail "нет заголовка $hdr"; fi
done
echo "$h" | grep -qi '^server:' && fail "заголовок Server раскрывает ПО" || note "  ok: Server не раскрывается"

note ""
note "== TLS"
if echo | openssl s_client -connect "$D:443" -servername "$D" -tls1_2 2>/dev/null | grep -qE 'Cipher is [A-Z0-9]'; then
  note "  ok: TLS 1.2"
else
  fail "TLS 1.2 не отвечает"
fi
if echo | openssl s_client -connect "$D:443" -servername "$D" -tls1_1 2>/dev/null | grep -qE 'Cipher is [A-Z0-9]'; then
  fail "принимается устаревший TLS 1.1"
else
  note "  ok: TLS 1.1 отклонён"
fi
cert=$(echo | openssl s_client -connect "$D:443" -servername "$D" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
[ -n "$cert" ] && note "  сертификат до: $cert"

note ""
note "== изоляция контейнеров"
for s in $(docker compose config --services 2>/dev/null); do
  info=$(docker inspect "stoat-$s-1" --format '{{json .HostConfig.SecurityOpt}}|{{.HostConfig.ReadonlyRootfs}}|{{json .HostConfig.CapDrop}}' 2>/dev/null) || continue
  [ -n "$info" ] || continue
  sec=${info%%|*}; rest=${info#*|}; ro=${rest%%|*}; caps=${rest#*|}
  case "$sec" in *no-new-privileges*) : ;; *) fail "$s: нет no-new-privileges" ;; esac
  case "$caps" in *ALL*) : ;; *) fail "$s: нет cap_drop ALL" ;; esac
  [ "$ro" = "true" ] || note "  $s: rootfs rw (допустимо для сервисов с записью)"
done

note ""
note "== права на секреты"
for f in secrets.env soundboard.env revcord.env Revolt.toml livekit.yml .env.web; do
  [ -f "$f" ] || continue
  perm=$(stat -f '%Lp' "$f")
  if [ "$perm" = "600" ]; then note "  ok: $f 600"; else fail "$f: права $perm, ожидается 600"; fi
done

note ""
note "== обновления ОС"
upd=$(softwareupdate -l 2>&1)
echo "$upd" >> "$OUT"
if echo "$upd" | grep -qi 'No new software'; then
  note "  ok: обновлений нет"
elif echo "$upd" | grep -q '^\s*\*'; then
  note "  есть доступные обновления (см. отчёт)"
else
  note "  статус неизвестен: сервер обновлений Apple не ответил"
fi

note ""
if [ "${1:-}" = "--accept" ]; then
  printf '%s' "$findings" | grep -v '^$' | sort -u > "$BASELINE"
  note "ИТОГ: текущие замечания записаны в baseline ($(grep -c . "$BASELINE" 2>/dev/null || echo 0) шт.)"
  exit 0
fi

known=""
new=""
if [ -f "$BASELINE" ]; then
  new=$(printf '%s' "$findings" | grep -v '^$' | grep -Fxv -f "$BASELINE" || true)
  known=$(printf '%s' "$findings" | grep -v '^$' | grep -Fxf "$BASELINE" || true)
  [ -n "$known" ] && note "  известных замечаний: $(printf '%s\n' "$known" | grep -c .)"
fi

if [ -z "$findings" ]; then
  note "ИТОГ: замечаний нет"
  "$ROOT/scripts/checks/notify.sh" "Stoat: плановый аудит $(date '+%d.%m') — замечаний нет." >/dev/null 2>&1 || true
elif [ -z "$new" ] && [ -n "$known" ]; then
  note "ИТОГ: только известные замечания, новых нет"
else
  note "ИТОГ: новые замечания"
  printf '%s' "$findings" >> "$OUT"
  "$ROOT/scripts/checks/notify.sh" "Stoat: аудит $(date '+%d.%m') нашёл новые замечания:
${new}Отчёт: ~/stoat/logs/audits/audit-$(date +%Y%m%d).txt" >/dev/null 2>&1 || true
fi

ls -1t "$AUDIT_DIR"/audit-*.txt 2>/dev/null | tail -n +13 | xargs -r rm -f 2>/dev/null
[ -z "$new" ]
