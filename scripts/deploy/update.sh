#!/bin/bash
# Безопасное обновление стенда: проверки -> бэкап -> git pull -> сборка -> подъём -> health-gate -> откат.
# Использование:
#   update.sh --dry-run      показать план, ничего не меняя
#   update.sh                полное обновление с бэкапом
#   update.sh --skip-backup  без бэкапа (только если бэкап уже сделан сегодня)
#   update.sh --skip-git     без git pull (обновить из уже разложенных файлов)
set -uo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
cd "$ROOT" || exit 1

D=mystoat53382472.duckdns.org
LOG_DIR="$ROOT/logs/updates"
mkdir -p "$LOG_DIR"

DRY=0
SKIP_BACKUP=0
SKIP_GIT=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --skip-backup) SKIP_BACKUP=1 ;;
    --skip-git) SKIP_GIT=1 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "неизвестный аргумент: $a" >&2; exit 2 ;;
  esac
done

STAMP=$(date +%Y%m%d-%H%M%S)
RUN_LOG="$LOG_DIR/$STAMP.log"
exec > >(tee -a "$RUN_LOG") 2>&1

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
notify() { "$ROOT/scripts/checks/notify.sh" "$1" >/dev/null 2>&1 || log "notify failed"; }
die() { log "СТОП: $*"; [ "$DRY" = 0 ] && notify "Stoat: обновление остановлено — $*"; exit 1; }

wait_db() {
  local i
  for i in $(seq 1 60); do
    if docker compose exec -T database mongosh --quiet --eval 'db.runCommand({ping:1}).ok' 2>/dev/null | grep -q 1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

health() {
  local bad="" code line u
  for u in "https://$D/" "https://$D/api/" "https://$D/invites/api/health"; do
    code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$u" 2>/dev/null)
    [ "$code" = "200" ] || bad="$bad ${u#https://$D}=${code:-000}"
  done
  while IFS= read -r line; do
    case "$line" in *unhealthy*) bad="$bad unhealthy:${line%%|*}" ;; esac
  done <<EOF
$(docker compose ps --format '{{.Service}}|{{.Status}}')
EOF
  if [ -n "$bad" ]; then
    log "health: $bad"
    return 1
  fi
  return 0
}

[ "$DRY" = 1 ] && log "=== обновление $STAMP (dry-run)" || log "=== обновление $STAMP"

log "== предполётные проверки"
docker compose config -q || die "compose.yml невалиден"
avail_mb=$(df -Pm /System/Volumes/Data | awk 'NR==2{print $4}')
[ "${avail_mb:-0}" -ge 5120 ] || die "меньше 5 ГиБ свободно (${avail_mb:-?} МиБ)"
log "свободно ${avail_mb} МиБ"

PREV_HEAD=""
if [ -d .git ]; then
  if [ -n "$(git status --porcelain)" ]; then
    log "незафиксированные изменения в конфигах:"
    git status --porcelain | sed 's/^/  /'
    die "зафиксируй или откати изменения (scripts/checks/check-config-drift.sh)"
  fi
  PREV_HEAD=$(git rev-parse HEAD)
  log "HEAD $PREV_HEAD"
fi

if [ "$SKIP_BACKUP" = 0 ]; then
  if [ "$DRY" = 1 ]; then
    log "== бэкап: scripts/backup/backup.sh (в dry-run пропущен)"
  else
    log "== бэкап"
    ./scripts/backup/backup.sh || die "бэкап не удался"
  fi
else
  log "== бэкап пропущен (--skip-backup)"
fi

GIT_PULL=0
if [ -d .git ] && [ "$SKIP_GIT" = 0 ]; then
  if git remote get-url origin >/dev/null 2>&1; then
    GIT_PULL=1
    log "== git: origin $(git remote get-url origin)"
  else
    log "== git: remote origin не настроен, pull пропущен"
  fi
else
  log "== git pull пропущен"
fi

if [ "$DRY" = 1 ]; then
  log "== план:"
  [ "$GIT_PULL" = 1 ] && log "  1) git fetch && git pull --ff-only"
  log "  2) docker compose build"
  log "  3) docker compose up -d --remove-orphans"
  log "  4) ожидание БД + health: главная, API, инвайты, отсутствие unhealthy"
  log "  5) при провале: откат git и повторный up --build"
  log "== сервисы: $(docker compose config --services | tr '\n' ' ')"
  log "dry-run завершён"
  exit 0
fi

notify "Stoat: начинаю обновление ($(date '+%d.%m %H:%M'))."
START=$(date +%s)

if [ "$GIT_PULL" = 1 ]; then
  log "== git fetch/pull"
  git fetch --prune origin || die "git fetch не удался"
  git pull --ff-only || die "git pull --ff-only не удался (истории разошлись)"
fi

docker compose images > "$LOG_DIR/$STAMP.images" 2>/dev/null || true

log "== сборка"
docker compose build 2>&1 | tail -20 || die "сборка не удалась"

log "== подъём"
docker compose up -d --remove-orphans 2>&1 | tail -25 || die "docker compose up не удался"

if wait_db && health; then
  DUR=$(( $(date +%s) - START ))
  log "== успех за ${DUR}s"
  docker compose ps --format '{{.Service}}\t{{.Status}}' > "$LOG_DIR/$STAMP.ps" 2>/dev/null || true
  notify "Stoat: обновление завершено за ${DUR}s, проверки прошли."
  exit 0
fi

log "== ОТКАТ"
if [ -n "$PREV_HEAD" ] && [ "$(git rev-parse HEAD 2>/dev/null)" != "$PREV_HEAD" ]; then
  git reset --hard "$PREV_HEAD" || log "git reset не удался"
  log "git вернулся на $PREV_HEAD"
fi
docker compose up -d --build --remove-orphans 2>&1 | tail -20

if wait_db && health; then
  notify "Stoat: обновление не прошло проверку, выполнен откат. Стенд работает."
  log "== откат успешен"
else
  notify "Stoat: обновление не прошло И откат не восстановил стенд. Нужна ручная проверка."
  log "== откат не помог"
fi
exit 1
