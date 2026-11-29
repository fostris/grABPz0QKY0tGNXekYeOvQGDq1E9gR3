#!/bin/bash
# Diagnostics for the Discord <-> Stoat bridge. Run on the Mac, from anywhere.
set -uo pipefail
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

COMPOSE=(docker compose --profile bridge)
DOMAIN="${STOAT_DOMAIN:-mystoat53382472.duckdns.org}"

echo "=== контейнер"
"${COMPOSE[@]}" ps revcord 2>&1
echo

echo "=== токены в revcord.env"
if [ ! -f revcord.env ]; then
  echo "ФАЙЛА НЕТ — запустите scripts/deploy/revcord-up.sh"
else
  for key in DISCORD_TOKEN REVOLT_TOKEN; do
    value=$(grep -E "^${key}=" revcord.env | tail -n1 | cut -d= -f2- | tr -d '[:space:]')
    if [ -n "$value" ]; then
      echo "$key: задан (${#value} символов)"
    else
      echo "$key: ПУСТО"
    fi
  done
  api=$(grep -E '^API_URL=' revcord.env | tail -n1 | cut -d= -f2-)
  echo "API_URL: ${api:-не задан}"
fi
echo

echo "=== логи (вход и ошибки)"
"${COMPOSE[@]}" logs --no-color --tail=200 revcord 2>&1 \
  | grep -E 'Logged in as|Connection has been established|error|Error|disallowed intents' \
  | tail -n 20
echo

echo "=== DNS и API изнутри контейнера"
"${COMPOSE[@]}" exec -T revcord node -e '
  const api = process.env.API_URL;
  if (!api) {
    console.log("  API_URL не задан в окружении контейнера");
    process.exit(0);
  }
  const dns = require("dns");
  const url = new URL(api);
  dns.lookup(url.hostname, (e, address) => {
    console.log("  " + url.hostname + " -> " + (e ? "ОШИБКА: " + e.message : address));
  });
  fetch(api)
    .then(async (r) => {
      const text = await r.text();
      let ws = "";
      try { ws = JSON.parse(text).ws || ""; } catch {}
      console.log("  GET " + api + " -> HTTP " + r.status + (ws ? ", ws=" + ws : ""));
    })
    .catch((e) => console.log("  GET API -> ОШИБКА: " + e.message));
' 2>&1
echo

echo "=== файл базы"
"${COMPOSE[@]}" exec -T revcord ls -l /app/data 2>&1
echo
echo "Домены: ${DOMAIN} должен резолвиться в caddy внутри сети (алиас STOAT_DOMAIN)."
