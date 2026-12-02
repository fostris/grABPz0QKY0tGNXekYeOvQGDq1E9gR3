#!/bin/bash
# Сверяет конфиги стенда с последним зафиксированным состоянием в git.
# Код 0 — дрейфа нет, 1 — есть незафиксированные изменения.
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

LOG="$ROOT/logs/config-drift.log"
mkdir -p "$ROOT/logs"
STAMP=$(date '+%Y-%m-%d %H:%M:%S')
drift=$(git status --porcelain)

if [ -z "$drift" ]; then
  echo "$STAMP ok: конфиги совпадают с HEAD $(git rev-parse --short HEAD)" >> "$LOG"
else
  {
    echo "$STAMP DRIFT: изменения не зафиксированы"
    echo "$drift"
  } >> "$LOG"
  echo "DRIFT: изменения конфигов не зафиксированы в git:" >&2
  echo "$drift" >&2
fi

# держим журнал коротким
tail -n 500 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
[ -z "$drift" ]
