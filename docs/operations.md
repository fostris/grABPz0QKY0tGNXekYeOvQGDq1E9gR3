# Эксплуатация

> Ежедневные команды, обновления, бэкапы, сертификаты, приглашения и диагностика.
> Навигация: [README](../README.md).

## Ежедневные команды

Все команды выполняются из корня проекта (`~/stoat`):

```bash
docker compose ps                      # состояние контейнеров
docker compose logs --tail=50 web      # логи сервиса
docker compose up -d                   # поднять/обновить стек
docker compose up -d --build soundboard
docker compose restart caddy livekit
```

Проверка снаружи:

```bash
curl -s https://mystoat53382472.duckdns.org/api/ -o /dev/null -w '%{http_code}\n'
curl -s https://mystoat53382472.duckdns.org/soundboard/api/health
```

## Обновление

1. `git pull` (или скопировать изменённые файлы на Mac).
2. Если менялись `compose.yml`, `Caddyfile` или Dockerfile — `docker compose up -d --build`.
3. Если менялись патчи в `web/` — `docker compose up -d --force-recreate web`.
4. Проверить `docker compose ps` и логи.

Перед обновлением полезно сделать бэкап (см. ниже).

### Пересоздание отдельного сервиса

`docker compose up -d --no-deps --force-recreate <сервис>` даёт контейнеру
новый IP. **Caddy резолвит адреса апстримов один раз при старте**
(`api:14702`, `web:5000`, …), поэтому после любого пересоздания сервиса,
который он проксирует, нужно пересоздать и Caddy:

```bash
docker compose up -d --no-deps --force-recreate api events autumn
docker compose up -d --no-deps --force-recreate caddy
```

Иначе запросы к пересозданному сервису висят до таймаута, пока Caddy не
будет перезапущен. Для правки только `Caddyfile` достаточно
`docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.

Отдельно про RabbitMQ: после пересоздания `rabbit` долгоживущие соединения
`api`, `events` и `autumn` остаются «висящими», и `events` начинает сыпать
`InvalidChannelState(Error, "basic.publish")` — события перестают доходить до
клиентов. После `rabbit` пересоздайте и эти сервисы:

```bash
docker compose up -d --no-deps --force-recreate api events autumn
docker compose up -d --no-deps --force-recreate caddy
```

## Бэкапы

Ежедневный бэкап ставится один раз:

```bash
scripts/setup/setup-backup.sh
```

Скрипт создаёт age-ключ `~/.age/key.txt`, пишет `~/.stoat-backup.env`, ставит
launchd-агент `org.stoat.backup` на **03:30** и сразу делает первый бэкап с
проверкой восстановлением.

Что делает `scripts/backup/backup.sh`:

* `mongodump --db revolt` в зашифрованный `backup/daily/db-<STAMP>.gz.age`;
* `tar.gz` конфигов и секретов → `backup/daily/config-<STAMP>.tgz.age`;
* `age` на публичный ключ, SHA-256 в `SHA256-<STAMP>.txt`;
* хранит 7 дневных и 4 недельных копии;
* если в `~/.stoat-backup.env` задан `OFFSITE_DIR`, копирует зашифрованные
  файлы туда через `rsync`.

Проверка восстановлением:

```bash
scripts/backup/restore-test.sh
```

Скрипт расшифровывает последний дамп, проверяет контрольные суммы,
восстанавливает в отдельную базу `revolt_restore`, сверяет число
пользователей/каналов/серверов/сообщений и удаляет временную базу.

Логи: `logs/backup.log` и `logs/backup.err.log`. Статус агента:
`launchctl print gui/$(id -u)/org.stoat.backup`.

`scripts/backup/export.sh` и `import.sh` остаются только для разового
переноса со старой машины (WSL → Mac), а не для регулярного бэкапа.

## Файрвол и LAN

LAN-доступ к dev-сервисам, ARDAgent и Syncthing discovery закрыт pf-якорем
`stoat-lan`; loopback и Tailscale разрешены. Установка/обновление:

```bash
sudo scripts/setup/setup-host-firewall.sh
sudo pfctl -a stoat-lan -s rules
```

Скрипт создаёт `/etc/pf.anchors/stoat-lan`, добавляет якорь в `/etc/pf.conf`
и ставит launchd `org.stoat.firewall`. В LAN остаются только Stoat, Steam
Remote Play и Palworld; Python-сервисы слушают `127.0.0.1`, Syncthing —
`100.76.22.67:22000`.

## Сертификат

Продление — `scripts/certs/renew-cert.sh`, запускается launchd раз в сутки в
04:15 (plist: `scripts/setup/org.stoat.certbot.plist`). Переустановить задание:

```bash
scripts/setup/setup-renew.sh
```

Проверка: `launchctl list | grep stoat`, даты сертификата:

```bash
openssl x509 -in certs/live/mystoat53382472.duckdns.org/fullchain.pem -noout -dates
```

## Приглашения

В `Revolt.toml`:

```toml
[api.registration]
invite_only = true
```

Поэтому новый аккаунт без кода не создать.

### Панель в клиенте

Владелец инстанса (`privileged`) видит в клиенте зелёную кнопку **🎟** рядом
с кнопкой саундборда. В панели можно:

* посмотреть все коды: свободен / частично использован / использован / истёк,
  счётчик использований, срок, кто использовал и заметку;
* создать от 1 до 20 кодов, задать лимит использований на код (1–100) и срок
  жизни (бессрочно, 1 час, 24 часа, 7 или 30 дней);
* скопировать один код, весь список или готовый текст приглашения;
* отозвать свободный код или удалить старый.

Панель — это патч `web/invites-patch.js`; данные и проверки — сервис
`invites` в `compose.yml`. Остальные участники кнопки не видят, а сервис всё
равно отвечает им `403`.

Если у владельца в базе нет флага `privileged`, кнопки не будет. Проверить и
выдать его (подставьте свой username):

```bash
docker compose exec -T database mongosh --quiet revolt \
  --eval 'db.users.updateOne({username: "fostris"}, {$set: {privileged: true}})'
```

После этого владельцу нужно перелогиниться или перезагрузить клиент.

### Как это работает

API v0.16.5 знает только `used` и `claimed_by`, причём **не проверяет
`used`**: без прослойки один код можно было бы использовать сколько угодно
раз. Поэтому Caddy отправляет `POST /api/auth/account/create` в `invites`, а
тот:

1. атомарно занимает одно использование (`$inc: {uses: 1}`) с проверкой
   `expires_at` и `uses < max_uses`;
2. передаёт исходный запрос в API;
3. откатывает счётчик, если API ответил ошибкой.

Поэтому при недоступном сервисе `invites` регистрация тоже недоступна — это
осознанный выбор в пользу точных лимитов.

Дополнительные поля документа: `uses`, `max_uses`, `expires_at`, `created_at`,
`created_by`, `note`. API их игнорирует и при успехе обновляет только
`used`/`claimed_by`. Старые коды без счётчиков считаются одноразовыми и
бессрочными; сервис при старте проставляет им `uses`/`max_uses`.

### Проверка и обслуживание

```bash
cd ~/stoat
docker compose ps invites
docker compose logs --tail=50 invites
curl -s https://mystoat53382472.duckdns.org/invites/api/health   # {"ok":true}
```

После изменения `invites/server.js` или `web/invites-patch.js`:

```bash
docker compose up -d --build invites web
```

Патч веб-клиента применяется при старте контейнера `web`; клиенту нужен полный
перезапуск или закрытие всех вкладок, чтобы обновился service worker.

### Команды на случай отказа панели

Коды можно создать и напрямую, но без срока и счётчика они будут одноразовыми
и бессрочными:

```bash
docker compose exec -T database mongosh --quiet revolt \
  --eval 'db.account_invites.insertOne({_id: "код-приглашения", used: false, claimed_by: null, uses: 0, max_uses: 1, created_at: new Date()})'
```

Посмотреть состояние:

```bash
docker compose exec -T database mongosh --quiet revolt \
  --eval 'db.account_invites.find().toArray().forEach(d => print(d._id + "  used=" + d.used + "  uses=" + (d.uses ?? 0) + "/" + (d.max_uses ?? 1)))'
```

Удалить код:

```bash
docker compose exec -T database mongosh --quiet revolt \
  --eval 'db.account_invites.deleteOne({_id: "код-приглашения"})'
```

`scripts/invites/make-invites.sh` создаёт пачку кодов и печатает их списком.
8 кодов выданы 28.11.2026 — актуальный список в `stoat-share/invites.txt`
на рабочем ПК.

Captcha в конфиге не настроена, поэтому друзьям достаточно кода. Пароль
проверяется на «популярность»: `12345678` и подобные API отклонит с ошибкой
`CompromisedPassword`.

---

## Kali (пентест-контейнер)

Контейнер `kali` живёт вне `compose.yml`: он запущен вручную в сети
`pentest-copilot_default` с данными в
`~/projects/pentest-copilot/kali-data`. Образ —
`pentest-copilot-kali:secure`, а не `:latest`: пароль root выставлен внутри
слоя образа, и запуск из `:latest` вернул бы пустой пароль.

* Пароль root: `~/kali/root-password.txt` (права `600`). При смене —
  `docker exec -i kali chpasswd`, затем сохранить новый файл.
* Порты опубликованы только на `127.0.0.1`: `4200` (shellinabox), `4242→22`
  (sshd), `9020`, `5901` (VNC), `1194/udp` (OpenVPN).
* С Windows/телефона доступ идёт через Tailscale: launchd-задание
  `~/Library/LaunchAgents/local.kali-tailnet.plist` поднимает три `socat` на
  `<tailnet-ip>:4200/4242/9020` → `127.0.0.1`. Docker не может слушать адрес
  Tailscale напрямую. Если IP ноды сменится — поправить `bind=` в plist и
  `launchctl bootout gui/501/local.kali-tailnet` + `bootstrap` заново.

```bash
docker ps --filter name=kali                # состояние
docker logs --tail 20 kali                  # entrypoint: sshd + shellinabox
launchctl print gui/501/local.kali-tailnet | grep -E 'state|pid'
curl -s -o /dev/null -w '%{http_code}\n' http://<tailnet-ip>:4200/
```

Пересоздание (без `privileged`, с caps и лимитами) — в
[security.md](security.md), §2. После пересоздания пароль остаётся, потому что
он в образе `:secure`; если контейнер когда-нибудь удалят вместе с образом,
пароль придётся задать заново.

## Уборка после переезда

* `rabbitmq` (остаток мёртвого `spacebar-stack`) остановлен, `restart=no`.
  `caddy`, `jarvis_twin_bot`, `warehouse_bot` уже были в `Exited`.
* Служебные порты, которые торчали в локальную сеть, перевешены на
  `127.0.0.1`: redis `6379`, mongo `27017`, kali VNC `5901`, kali OpenVPN
  `1194/udp`. Контейнеры пересозданы вручную (`scripts/diag/cleanup-ports.sh`), данные
  лежат в томах `pentest-copilot_redis-data` / `pentest-copilot_mongodb-data`,
  а слой самого `kali` занимает 16 КБ, так что пересоздание ничего не теряет.
  Old-конфиги сохранены в `backup/containers-<дата>/*.json`.
* Kali 30.11.2026 пересоздан без `privileged`: caps вместо всего,
  лимиты, порты только на `127.0.0.1`, пароль root, доступ с других
  устройств — через Tailscale (раздел «Kali» выше).

## Скрипты

| Папка | Назначение |
|---|---|
| `scripts/setup/` | подготовка Mac, launchd-задание продления сертификата |
| `scripts/deploy/` | запуск compose, revcord, зеркала образов |
| `scripts/backup/` | экспорт и импорт данных |
| `scripts/certs/` | сертификаты, Caddyfile |
| `scripts/checks/` | проверки после установки и перезагрузки |
| `scripts/diag/` | разовая диагностика (исторические скрипты) |
| `scripts/invites/` | резервное создание кодов без панели (устаревший способ) |

Все скрипты сами переходят в корень проекта, поэтому запускать их можно из
любого каталога.
