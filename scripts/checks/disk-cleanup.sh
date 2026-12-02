#!/bin/bash
# Чистит только безопасное: dangling-образы, build cache и неиспользуемые образы старше окна.
# Запускается по расписанию; пишет отчёт в logs/disk-cleanup.log.
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

LOG="$ROOT/logs/disk-cleanup.log"
mkdir -p "$ROOT/logs"
STAMP=$(date '+%Y-%m-%d %H:%M:%S')
VOL=/System/Volumes/Data

avail_before=$(df -Pk "$VOL" | awk 'NR==2{print $4}')
used_pct_before=$(df -P "$VOL" | awk 'NR==2{gsub("%","",$5); print $5}')

{
  echo "=== $STAMP"
  echo "до: занято ${used_pct_before}%, свободно $((avail_before/1024/1024)) ГиБ"
  docker builder prune -f --filter until=168h 2>&1 | tail -1
  docker image prune -f --filter until=720h 2>&1 | tail -1
  docker image prune -af --filter until=720h 2>&1 | tail -1
  docker container prune -f --filter until=720h 2>&1 | tail -1
} >> "$LOG"

avail_after=$(df -Pk "$VOL" | awk 'NR==2{print $4}')
used_pct=$(df -P "$VOL" | awk 'NR==2{gsub("%","",$5); print $5}')
freed=$(( (avail_after - avail_before) / 1024 / 1024 ))

{
  echo "после: занято ${used_pct}%, свободно $((avail_after/1024/1024)) ГиБ, освобождено ${freed} ГиБ"
  if [ "$used_pct" -ge 90 ]; then
    echo "CRITICAL: диск занят ${used_pct}% — нужна ручная чистка"
  elif [ "$used_pct" -ge 80 ]; then
    echo "WARN: диск занят ${used_pct}% — стоит проверить крупные каталоги"
  else
    echo "ok"
  fi
  echo
} >> "$LOG"

tail -n 400 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

[ "$used_pct" -lt 90 ]
