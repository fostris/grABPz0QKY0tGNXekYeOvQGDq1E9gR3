#!/bin/bash
# Отправляет сообщение в Telegram через локальный SOCKS-egress.
# Использование: notify.sh "текст"   (код 0 — отправлено)
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
ENV_FILE=${STOAT_NOTIFY_ENV:-$HOME/projects/tg-autopost/.env}
PROXY=${STOAT_NOTIFY_PROXY:-127.0.0.1:10808}
LOG="$ROOT/logs/notify.log"

[ -n "${1:-}" ] || { echo "usage: notify.sh <text>" >&2; exit 2; }
mkdir -p "$ROOT/logs"

TOKEN=$(awk -F= '/^BOT_TOKEN=/{sub(/^BOT_TOKEN=/,""); gsub(/["'"'"']/,""); print}' "$ENV_FILE" 2>/dev/null)
CHAT=$(awk -F= '/^ADMIN_CHAT_ID=/{sub(/^ADMIN_CHAT_ID=/,""); gsub(/["'"'"']/,""); print}' "$ENV_FILE" 2>/dev/null)
if [ -z "$TOKEN" ] || [ -z "$CHAT" ]; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') нет Telegram-креденшелов в $ENV_FILE" >> "$LOG"
  exit 1
fi

code=$(curl -s -m 25 --socks5-hostname "$PROXY" -o /dev/null -w '%{http_code}' \
  --data-urlencode "chat_id=$CHAT" --data-urlencode "text=$1" \
  "https://api.telegram.org/bot$TOKEN/sendMessage")
if [ "$code" != "200" ]; then
  code=$(curl -s -m 15 -o /dev/null -w '%{http_code}' \
    --data-urlencode "chat_id=$CHAT" --data-urlencode "text=$1" \
    "https://api.telegram.org/bot$TOKEN/sendMessage")
fi
echo "$(date '+%Y-%m-%d %H:%M:%S') http=$code $(printf '%s' "$1" | head -1)" >> "$LOG"
tail -n 200 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
[ "$code" = "200" ]
