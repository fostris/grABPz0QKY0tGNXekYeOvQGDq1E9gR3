# Мост Discord ↔ Stoat (revcord)

> Навигация: [README](../README.md).

## Быстрый старт

Мост включается отдельно и не мешает основному стеку: в compose у сервиса
`revcord` профиль `bridge`, поэтому `docker compose up -d` его не трогает.

```bash
cd ~/stoat
cp examples/revcord.env.example revcord.env   # вписать DISCORD_TOKEN и REVOLT_TOKEN
chmod 600 revcord.env
scripts/deploy/revcord-up.sh                  # сборка + запуск + проверка входа
scripts/checks/check-revcord.sh               # диагностика, если что-то не так
```

Пары каналов создаются командами `/connect channel:<канал Stoat>` в Discord
и `rc!connect <канал Discord>` в Stoat; связь двусторонняя. Подробная
инструкция — ниже.

---

Мост на базе [revcord](https://github.com/mayudev/revcord): сообщения из
выбранных каналов Stoat попадают в Discord и наоборот. Пересылаются текст,
вложения, ответы, правки и удаления, эмбеды и эмодзи. Голос **не** мостится.

Схема: контейнер `revcord` в нашем compose-стеке подключается к Discord по
HTTPS/WSS и к нашему Stoat API по публичному домену. Внутри compose-сети
`STOAT_DOMAIN` (из `.env`) резолвится в контейнер `caddy`, поэтому запросы к
API не выходят в интернет и не зависят от hairpin NAT роутера. Наружу портов
не открывается.

Пара «канал Discord ↔ канал Stoat» создаётся один раз и работает в обе
стороны. Один канал можно связать только с одним каналом на другой стороне.

---

## 1. Бот в Discord

1. Откройте <https://discord.com/developers/applications> → **New
   Application**, назовите, например, `Stoat bridge`.
2. Слева **Bot** → **Reset Token** → скопируйте токен (это
   `DISCORD_TOKEN`). Токен показывается один раз.
3. Там же, **Privileged Gateway Intents** → включите **Message Content
   Intent**. Без этого мост падает с `Used disallowed intents`.
4. Слева **OAuth2 → URL Generator**:
   * Scopes: `bot`, `applications.commands`;
   * Bot Permissions: `View Channels`, `Send Messages`, `Manage Webhooks`,
     `Embed Links`, `Attach Files`, `Read Message History`
     (или просто `Administrator`).
5. Откройте получившуюся ссылку и добавьте бота на нужный Discord-сервер.

`Manage Webhooks` обязателен: сообщения из Stoat публикуются в Discord через
вебхук, чтобы у них были ник и аватар автора. Слэш-команды (`/connect`)
доступны только администраторам Discord.

## 2. Бот в Stoat

1. На своём сервере откройте настройки пользователя → **My Bots** →
   **Create Bot**. Скопируйте токен — это `REVOLT_TOKEN`.
2. Добавьте бота на сервер Stoat (кнопка **Add to Server** в профиле бота
   либо **Настройки сервера → Боты**).
3. Выдайте боту роль с правами:
   * **Masquerade** (обязательно — иначе он не сможет писать от имени
     пользователей Discord);
   * `View Channel`, `Send Messages`, `Read Message History`,
     `Manage Messages` (для правок и удалений).

Команды `rc!` в Stoat принимаются только от владельца сервера.

## 3. Настройка и запуск (Mac, `~/stoat`)

```bash
cd ~/stoat

# 1. Скопировать шаблон и вписать токены
cp examples/revcord.env.example revcord.env
chmod 600 revcord.env
$EDITOR revcord.env

# 2. Собрать и запустить (первая сборка — несколько минут)
scripts/deploy/revcord-up.sh

# 3. Если что-то не так — диагностика
scripts/checks/check-revcord.sh
```

Первая сборка скачивает исходники revcord с GitHub (закреплённый коммит в
`revcord/Dockerfile`) и зависимости — это несколько минут. На этой сети npmjs
обрывает длинные загрузки (`ECONNRESET`), поэтому по умолчанию используется
его полное зеркало `registry.npmmirror.com`; целостность пакетов всё равно
проверяется по `package-lock.json`. Если зеркало недоступно,
`scripts/deploy/revcord-up.sh` повторяет сборку с официальным npmjs. Вручную:

```bash
docker compose --profile bridge build \
  --build-arg NPM_REGISTRY=https://registry.npmjs.org revcord
docker compose --profile bridge up -d --no-build revcord
```

`revcord.env` должен выглядеть так (без кавычек и пробелов вокруг `=`):

```
DISCORD_TOKEN=...
REVOLT_TOKEN=...
API_URL=https://mystoat53382472.duckdns.org/api
REVOLT_ATTACHMENT_URL=https://mystoat53382472.duckdns.org/autumn
```

Проверить, что мост поднялся:

```bash
docker compose logs --tail=50 revcord
# ожидаемые строки:
#   db  Connection has been established successfully.
#   Discord  Logged in as ...
#   Revolt  Logged in as ...
```

## 4. Связать каналы

В канале **Discord** (от администратора):

```
/connect channel:<имя или ID канала Stoat>
```

В канале **Stoat** (от владельца сервера):

```
rc!connect <имя или ID канала Discord>
```

Достаточно одной команды на пару — связь двусторонняя. Проверьте, отправив
сообщение, затем отредактируйте и удалите его.

| Действие | Discord | Stoat |
|---|---|---|
| Связать канал | `/connect channel:<…>` | `rc!connect <…>` |
| Список связей | `/connections` | `rc!connections` |
| Разорвать связь | `/disconnect` | `rc!disconnect` |
| Пересылать сообщения ботов | `/bots` | `rc!bots` |
| Справка | — | `rc!help` |

`/bots` по умолчанию включено. Выключите, если не хотите, чтобы сообщения
других ботов (в том числе мостов) дублировались.

## 5. Обслуживание

* Логи: `docker compose logs -f revcord`.
* Перезапуск: `docker compose restart revcord`.
* Остановка: `docker compose --profile bridge stop revcord`.
* База связей: `data/revcord/revcord.sqlite`. Чтобы сбросить все связи,
  остановите мост, удалите файл и запустите снова.
* В `docker compose up -d` сервис не входит (профиль `bridge`), чтобы
  не настроенный мост не висел в цикле перезапусков. После запуска через
  `scripts/deploy/revcord-up.sh` контейнер сам поднимается при перезагрузке Mac
  (`restart: unless-stopped`). После `docker compose down` запустите
  `scripts/deploy/revcord-up.sh` ещё раз.
* Обновление: поменяйте `REVCORD_REF` в `revcord/Dockerfile` на новый коммит
  из <https://github.com/mayudev/revcord/commits/main>, затем
  `docker compose build revcord && docker compose --profile bridge up -d revcord`.
* `revcord.env` содержит секреты: не выкладывайте его и не пересылайте в
  чатах. Он попадает в бэкап конфигурации (`scripts/backup/export.sh`), как и `secrets.env`.

## 6. Если не работает

| Симптом | Причина и решение |
|---|---|
| `Used disallowed intents` | Не включён **Message Content Intent** у Discord-бота. |
| Сообщения из Discord не доходят до Stoat | У бота Stoat нет **Masquerade**, он не в канале или канал не связан. |
| Сообщения из Stoat не доходят до Discord | У Discord-бота нет `Manage Webhooks`/`Send Messages` в этом канале; проверьте переопределения прав канала. |
| `No webhook in channel Discord#…` | Бот не смог создать вебхук: выдайте `Manage Webhooks` (или `Administrator`). |
| `At least one token was not provided` | Пустые `DISCORD_TOKEN`/`REVOLT_TOKEN` в `revcord.env`. |
| `ECONNREFUSED`/таймаут к API | Домен не резолвится в `caddy` внутри сети: проверьте, что в `.env` есть `STOAT_DOMAIN`, и выполните `scripts/checks/check-revcord.sh`. |
| Падение при отправке картинки из Discord в Stoat | Известный баг upstream ([issue #54](https://github.com/mayudev/revcord/issues/54)); обновите `REVCORD_REF`, если исправят. |
| Связи пропали после переезда | Не перенесли `data/revcord/revcord.sqlite` или `revcord.env`. |

Диагностика одной командой:

```bash
scripts/checks/check-revcord.sh
```

Она проверяет контейнер, заполненность токенов, вход в обе платформы, DNS и
доступность API изнутри контейнера, а также наличие файла базы.
