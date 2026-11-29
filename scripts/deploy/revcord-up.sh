#!/bin/bash
# Starts (or rebuilds) the Discord <-> Stoat bridge.
#
#   scripts/deploy/revcord-up.sh
#
# Run on the Mac. The script cd's to the project root itself. The first run builds the image from the pinned
# revcord commit, which takes a few minutes.
set -uo pipefail
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

COMPOSE=(docker compose --profile bridge)

if ! docker info >/dev/null 2>&1; then
  echo "Docker недоступен. Запустите Colima: colima start" >&2
  exit 1
fi

if [ ! -f revcord.env ]; then
  cp examples/revcord.env.example revcord.env
  chmod 600 revcord.env
  cat <<'EOF'
Создан revcord.env из шаблона, но токены не заполнены.

  1. Откройте revcord.env и впишите DISCORD_TOKEN и REVOLT_TOKEN.
  2. Запустите scripts/deploy/revcord-up.sh снова.

Как получить токены — см. docs/revcord.md (разделы «Discord» и «Stoat»).
EOF
  exit 1
fi

chmod 600 revcord.env 2>/dev/null || true

missing=0
for key in DISCORD_TOKEN REVOLT_TOKEN API_URL; do
  value=$(grep -E "^${key}=" revcord.env | tail -n1 | cut -d= -f2- | tr -d '[:space:]')
  if [ -z "$value" ]; then
    echo "В revcord.env не заполнен ${key}" >&2
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  if [ -z "$(grep -E '^API_URL=' revcord.env)" ]; then
    cat >&2 <<'EOF'
Для self-hosted Stoat в revcord.env нужны ещё два адреса:
  API_URL=https://mystoat53382472.duckdns.org/api
  REVOLT_ATTACHMENT_URL=https://mystoat53382472.duckdns.org/autumn
Без API_URL мост уйдёт на облачный api.revolt.chat и не сможет войти.
EOF
  fi
  echo "Заполните revcord.env и повторите запуск." >&2
  exit 1
fi

mkdir -p data/revcord

echo "== сборка revcord"
if ! "${COMPOSE[@]}" build revcord; then
  echo
  echo "Сборка не удалась (частая причина — сетевое зеркало npm)."
  echo "Повторяю с официальным registry.npmjs.org ..."
  "${COMPOSE[@]}" build \
    --build-arg NPM_REGISTRY=https://registry.npmjs.org revcord || exit 1
fi

echo
echo "== запуск revcord"
"${COMPOSE[@]}" up -d --no-build revcord
status=$?
if [ "$status" -ne 0 ]; then
  echo "docker compose завершился с ошибкой ($status)" >&2
  exit "$status"
fi

echo
echo "== ждём подключения к Discord и Stoat (до 120 секунд)"
ok=0
discord_ok=0
revolt_ok=0
for _ in $(seq 1 60); do
  logs=$("${COMPOSE[@]}" logs --no-color --tail=200 revcord 2>&1)
  printf '%s\n' "$logs" | grep -q 'Discord Logged in as' && discord_ok=1
  printf '%s\n' "$logs" | grep -q 'Revolt Logged in as' && revolt_ok=1
  if [ "$discord_ok" -eq 1 ] && [ "$revolt_ok" -eq 1 ]; then
    ok=1
    break
  fi
  if ! "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx revcord; then
    break
  fi
  sleep 2
done

echo
if [ "$ok" -eq 1 ]; then
  echo "Мост запущен:"
  printf '%s\n' "$logs" | grep -E 'Logged in as|db.*established' | tail -n 4
  cat <<'EOF'

Дальше подключите каналы (пары создаются один раз, работают в обе стороны):
  Discord:  /connect channel:<имя-или-ID-канала-Stoat>
  Stoat:    rc!connect <имя-или-ID-канала-Discord>
  Список:   /connections   или   rc!connections
  Убрать:   /disconnect    или   rc!disconnect
EOF
else
  echo "Мост пока не подтвердил вход. Последние строки лога:" >&2
  "${COMPOSE[@]}" logs --no-color --tail=40 revcord 2>&1 >&2
  echo
  echo "Проверьте токены и запустите scripts/checks/check-revcord.sh" >&2
  exit 1
fi
