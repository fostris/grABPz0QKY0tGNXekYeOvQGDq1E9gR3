# Безопасность

> Модель угроз, результаты аудита, чек-лист исправлений и проверки.
> Навигация: [README](../README.md). Аудит: 30.11.2026, Stoat v0.16.5.

Документ описывает, что именно защищается, от кого, что уже закрыто и что
осталось сделать. Он не заменяет [install.md](install.md) (там установка и
роутер) и [operations.md](operations.md) (там бэкапы и обновления), а собирает
всё, что касается безопасности, в одном месте.

Секретов, инвайт-кодов и приватных ключей в этом файле нет и быть не должно.
Пароли живут только в `secrets.env`, `soundboard.env`, `revcord.env` и
`livekit.yml`, которые в git не попадают.

## Модель угроз

Кто может атаковать и что он получит:

| Периметр | Кто | Что может | Главный барьер |
|---|---|---|---|
| Интернет | любой аноним | сканирование портов, брутфорс SSH, эксплуатация API и веб-клиента | наружу открыты только 80/443 и медиапорты LiveKit |
| LAN / Wi-Fi | сосед, гость, заражённое устройство | доступ к сервисам, слушающим `0.0.0.0` | их немного, но они есть (см. §2 и §8) |
| Участник сервера | аккаунт с инвайтом | загрузка файлов в саундборд, голос, текст в чате | проверка членства в сервере, `invite_only` |
| Скомпрометированный контейнер | процесс внутри Docker | чтение смонтированных секретов, атака на соседние контейнеры и хост | пока почти нет: без `cap_drop`, лимитов и разделения сетей |
| Хост | локальный пользователь/процесс | чтение конфигов с правами 644 | права файлов, FileVault |
| Потеря данных | диск, ошибка, обновление | пропадает переписка и аккаунты | бэкапы (сейчас их нет) |

Защищаем: переписку и вложения, голосовые каналы, аккаунты (пароли, токены
сессий), ключи LiveKit, сам хост и домашнюю сеть за ним.

Отдельно: **сервер — это доверенная точка для всех участников**. Кто получил
инвайт и загрузил файл, уже имеет какой-то доступ. Поэтому «участник сервера»
считается полу-доверенным, а не безопасным.

## Что уже закрыто

Проверено снаружи и на хосте 30.11.2026:

* наружу открыты только `80`, `443` и порты, нужные WebRTC: `7881/tcp`,
  `5349/tcp`, `3478/udp`, `51000–51020/udp`. MongoDB, Redis, RabbitMQ, MinIO,
  API, events, autumn, january, gifbox, pushd, soundboard, emoji-cache портов
  на хост не публикуют;
* HTTP отвечает `308` на HTTPS, сертификат валиден;
* API отдаёт `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` и
  rate limit 20 запросов / 10 с;
* админ-API Caddy (`2019/tcp`) не опубликован;
* `invite_only = true`: без кода аккаунт не создать. Пользователей 4,
  `privileged` — только владелец;
* `secrets.env` и `soundboard.env` — права `600`;
* `livekit.yml`, `secrets.env`, `soundboard.env`, `revcord.env`, `certs/`,
  `acme/`, `backup/` и логи исключены из git; в `examples/` только заглушки;
* десктоп-клиент обновляется только после сверки SHA-256 с `.sha256` из
  релиза;
* Colima публикует порты через SSH-проброс, отдельного демона наружу нет.

## Риски

| # | Риск | Уровень | Статус |
|---|---|---|---|
| 1 | SSH роутера доступен из интернета (`dropbear_0.48`) | критический | открыт |
| 2 | Kali: `privileged=true`, ttyd без пароля в LAN | высокий | открыт |
| 3 | Саундборд: открытые эндпоинты, нет лимитов, XSS | высокий | открыт |
| 4 | Веб-клиент без HSTS/CSP/анти-clickjacking | средний | открыт |
| 5 | `/emoji/*` — прокси в чужой CDN по любому пути | средний | открыт |
| 6 | Пароли БД/Rabbit/MinIO, права на конфиги | средний | открыт |
| 7 | Бэкапов базы нет | средний | открыт |
| 8 | Гигиена: firewall, обновления, Ollama, LiveKit, логи | низкий | открыт |

### 1. SSH роутера смотрит в интернет

На `192.168.0.1:22` (Sagemcom F@st 1744 v4, прошивка `F1744R_V1.66.5`)
отвечает `SSH-2.0-dropbear_0.48`. Это 2011 год: у dropbear этой ветки есть
публичные RCE и ошибки разбора ключей, а брутфорс по паролю идёт круглосуточно.
Это единственный WAN-порт вне Stoat и самая вероятная точка входа в сеть.

Почему это хуже остальных пунктов: за роутером стоит Mac с открытым SSH по
паролю и без файрвола. Успешный вход в роутер = доступ к LAN, а дальше — к
серверу.

Как исправить (только руками в веб-интерфейсе роутера):

1. Войти в `http://192.168.0.1` (логин/пароль — на наклейке или в вашем
   менеджере паролей).
2. Найти удалённое управление: разделы вида *Administration → Remote
   Management*, *Access Control*, *Security → Remote Access*. Выключить
   **SSH** и **Telnet** со стороны WAN. Оставить управление только из LAN.
3. Если пункта нет — проверить, не включён ли «Remote Assistance»/«TR-069»:
   провайдерские пульты часто открывают именно его.
4. Обновить прошивку, если вендор её выпустил. Для F@st 1744 v4 поддержка
   давно закончилась; если обновлений нет, роутер стоит считать
   недоверенным и не выставлять на нём ничего, кроме нужных портов.
5. Проверить с мобильного интернета (не из домашнего Wi-Fi):

   ```bash
   nc -vz -w 3 <публичный-IP> 22     # должно быть refused/timeout
   ```

6. Дополнительно: в роутере отключить UPnP и WPS, если они не нужны.

### 2. Kali: привилегированный контейнер и ttyd без пароля

Контейнер `kali` запущен с `privileged=true` — это фактически root на хосте
(Mac Studio). При этом `http://<LAN-IP>:4200` (ttyd) отдаёт `200` без
авторизации, `9020` тоже слушает LAN, а `4242` проброшен на `22` внутри
контейнера. Любой, кто попал в Wi-Fi (или в роутер из §1), получает
интерактивный root-терминал.

Как исправить:

```bash
# 1. Посмотреть, что именно запущено и какие порты проброшены
docker inspect kali --format '{{.HostConfig.Privileged}} {{json .HostConfig.PortBindings}}'
docker ps --filter name=kali --format '{{.Names}}\t{{.Ports}}'

# 2. Если контейнер нужен: пересоздать без privileged и только на loopback
#    (данные лежат в томах, слой контейнера ничего не теряет —
#    см. scripts/diag/cleanup-ports.sh)
docker rm -f kali
docker run -d --name kali \
  --security-opt no-new-privileges \
  -p 127.0.0.1:4200:4200 -p 127.0.0.1:9020:9020 -p 127.0.0.1:4242:22 \
  <образ>

# 3. ttyd — с логином и паролем (или за SSH-туннелем)
ttyd -c admin:<пароль> -p 4200 bash
```

Если контейнер нужен редко — проще останавливать его и поднимать по
необходимости:

```bash
docker stop kali          # порты исчезают вместе с контейнером
docker start kali         # вернуть, когда действительно нужен
```

Проверка: `curl -sI http://<LAN-IP>:4200/` должен не отвечать, а
`curl -sI http://127.0.0.1:4200/` — отвечать.

### 3. Саундборд

Единственный наш сервис, который разбирает пользовательские файлы через
`ffmpeg`/`ffprobe`, и единственный, у которого публичные эндпоинты отдают
данные, а не только состояние.

Что нашлось:

* `/soundboard/api/config`, `/api/status`, `/api/preview`, `/api/events`
  отвечают `200` без авторизации. Снаружи скачивается готовый WAV, а
  `/api/status` показывает id каналов, в которых сейчас играет звук;
* нет rate limit и нет ограничения числа одновременных конвертаций: цикл
  `curl` на `/api/preview` занимает все ядра (каждый запрос запускает
  `ffmpeg`);
* в `soundboard/public/app.js` текст ошибки вставляется через `innerHTML`
  (строка ~668) — это XSS, если текст ошибки когда-нибудь придёт из данных;
* контейнер работает от root, без `cap_drop`, без `no-new-privileges`, без
  лимитов памяти и CPU, корневая ФС на запись;
* смонтирован `livekit.yml` с ключом и секретом LiveKit: компромисс
  саундборда = ключи голосового сервера.

Как исправить (пакет A):

1. Лимиты в `soundboard/server.js`:
   * token bucket на IP для `/api/preview` (например 30/мин) и `/api/play`
     (например 10/мин), ответ `429` с `Retry-After`;
   * семафор на `toPcm()` (1–2 параллельные конвертации, остальные — в
     очередь с таймаутом), чтобы `ffmpeg` не выедал CPU;
   * потолок размера каталога `sounds/` и числа файлов, чтобы участник не
     забил диск.
2. Авторизация: `/api/preview` и `/api/status` — только с токеном сессии.
   Плеер в `app.js` грузит превью через `fetch` с заголовком
   `x-session-token` и `URL.createObjectURL(blob)`, а не через
   `<audio src>` (в `src` заголовки не передать).
3. XSS: заменить `innerHTML` с текстом ошибки на `textContent` (или собрать
   узел через `createElement`).
4. Docker: `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]`,
   `read_only: true` + `tmpfs: [/tmp]`, `pids_limit: 256`,
   `mem_limit: 512m`, `cpus: 1.0`, запуск от непривилегированного
   пользователя (каталог `/sounds` и том `/cache` должны быть ему доступны).
5. Секрет LiveKit: оставить монтирование, но с `read_only: true` (уже так) и
   помнить, что сервис обязан работать в отдельном контейнере без лишних
   прав.

Проверка после:

```bash
D=mystoat53382472.duckdns.org

# без токена — отказ
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/status"          # 401
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/preview?id=<id>" # 401

# с токеном — лимит срабатывает после 30 запросов
TOKEN=<токен сессии Stoat>
for i in $(seq 1 40); do
  curl -s -o /dev/null -w '%{http_code} ' -H "x-session-token: $TOKEN" \
    "https://$D/soundboard/api/preview?id=<id>&volume=0"
done; echo                                                                           # 200 … 429
```

### 4. Веб-клиент без защитных заголовков

Статика (`/`) отдаётся без `Strict-Transport-Security`, без CSP и без
`X-Frame-Options` (у API они есть, у HTML — нет). Плюс
`Access-Control-Allow-Origin: *`: это не уязвимость сама по себе, но лишнее
разрешение.

Последствия: сайт можно встроить в `<iframe>` (clickjacking), а любая XSS —
наша из §3 или найденная в самом Stoat — сразу уводит токен сессии, потому что
CSP её не ограничивает.

Как исправить (пакет A, в `Caddyfile`, до `reverse_proxy`):

```caddyfile
	header {
		Strict-Transport-Security "max-age=15552000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "SAMEORIGIN"
		Referrer-Policy "strict-origin-when-cross-origin"
		Permissions-Policy "geolocation=(), payment=(), usb=()"
		Cross-Origin-Opener-Policy "same-origin"
		-Server
	}
```

Важно: **не** добавлять в `Permissions-Policy` запрет на `microphone`,
`camera` и `display-capture` — иначе перестанут работать звонки и демонстрация
экрана.

CSP вводить в два шага: сначала `Content-Security-Policy-Report-Only` с
`default-src 'self'`, `img-src 'self' data: blob:`, `media-src 'self' blob:`,
`connect-src 'self' wss:`, `frame-ancestors 'self'`, `object-src 'none'`,
посмотреть нарушения в консоли (эмодзи, gifbox, вложения) и только потом
включить принудительно. Строгий CSP сразу сломает клиент: патчи из `web/`
добавляют inline-скрипты, поэтому понадобится либо `'unsafe-inline'` для
`script-src`, либо nonce — это отдельная задача.

`Access-Control-Allow-Origin: *` даёт флаг `--cors` у `sirv` в
`compose.yml`; для same-origin SPA он не нужен. Убирать — вместе с проверкой
десктоп-клиента (он ходит на тот же домен, но проверить стоит).

### 5. `/emoji/*` как прокси в чужой CDN

`emoji-cache/nginx.conf` проксирует в `static.stoat.chat` **любой** путь
(`location /`), а Caddy отдаёт этот сервис по `/emoji/*`. То есть наш домен
превращается в прокси к чужому CDN: чужой трафик идёт с нашего IP, а
неожиданные пути могут вернуть неожиданный ответ.

Как исправить:

```nginx
		# только SVG эмодзи: /emoji/twemoji/1f600.svg, /emoji/fluent-3d/...
		location ~ ^/emoji/[a-z0-9-]+/[a-z0-9-]+\.svg$ {
			# ...текущая логика прокси и кэша...
		}

		location / {
			return 404;
		}
```

Проверка:

```bash
D=mystoat53382472.duckdns.org
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/emoji/twemoji/1f600.svg"   # 200
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/emoji/../../etc/passwd"     # 404
```

### 6. Пароли БД, RabbitMQ, MinIO и права на конфиги

Внутри периметра сейчас всё на доверии:

* MongoDB запущена без аутентификации (`authenticatedUsers: []`);
* Redis без `requirepass`;
* RabbitMQ и MinIO: логин и пароль заданы прямо в `compose.yml`, и эти
  значения **лежат в публичном репозитории** (внутренние порты не опубликованы,
  но пароли уже известны всем);
* `livekit.yml`, `Revolt.toml`, `.env.web`, `stoat.json` — права `644`, их
  читает любой процесс и любой локальный пользователь.

Как исправить (пакет C, нужен maintenance window):

1. Сгенерировать новые пароли: `openssl rand -base64 32`.
2. MinIO: `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` в `compose.yml` и в
   `createbuckets`, плюс S3-URL в `secrets.env`. Затем перезапуск `minio`,
   `createbuckets`, `autumn`, `january` и `crond` — данные в томе при смене
   root-пароля не теряются.
3. RabbitMQ: `RABBITMQ_DEFAULT_USER` / `RABBITMQ_DEFAULT_PASS` и
   `RABBIT_URL`/`AMQP_URL` в `secrets.env`.
4. MongoDB: создать пользователя и включить `--auth`, обновить строку
   подключения в `secrets.env`. Порядок: бэкап → создать пользователя →
   включить `--auth` → перезапустить `api`, `events`, `pushd`,
   `voice-ingress`, `crond`.
5. Redis: `--requirepass` и пароль в `REDIS_URL`.
6. Права: `chmod 600 livekit.yml Revolt.toml .env.web stoat.json` (у
   `secrets.env` и `soundboard.env` уже 600).
7. Помнить, что `livekit.yml` читает ещё и `soundboard` — после смены ключа
   перезапустить и его.

Проверка:

```bash
docker compose exec -T redis redis-cli ping                    # NOAUTH
docker compose exec -T database mongosh --quiet --eval 'db.adminCommand({listDatabases:1})'  # Unauthorized
ls -l livekit.yml Revolt.toml .env.web stoat.json              # -rw-------
```

### 7. Бэкапов базы нет

В `~/stoat/backup` лежат только снимки конфигов
(`containers-20261127-2359`, `pre-structure-20261129-1821`). Дампа MongoDB
нет. Один `docker volume rm stoat_db` — и переписка исчезает безвозвратно.
Диск занят на 79%, при этом 47 ГБ занимают образы Docker, которые можно
удалить (`docker image prune -a`; после этого откат на старую версию потребует
повторной загрузки образа).

Минимальный набор (пакет C):

```bash
cd ~/stoat
mkdir -p backup
STAMP=$(date +%Y%m%d-%H%M)

# 1. База
docker compose exec -T database mongodump --archive --gzip \
  > "backup/db-$STAMP.gz"

# 2. Конфиги и секреты
tar czf "backup/config-$STAMP.tgz" \
  Revolt.toml secrets.env soundboard.env livekit.yml .env.web stoat.json \
  Caddyfile compose.yml assets acme

# 3. Зашифровать (age; приватный ключ хранить вне Mac)
age -r <публичный-ключ> -o "backup/db-$STAMP.gz.age" "backup/db-$STAMP.gz"
rm "backup/db-$STAMP.gz"

# 4. Убрать нешифрованные копии и проверить, что файл читается
age -d -i ~/.age/key.txt "backup/db-$STAMP.gz.age" | gzip -dc | head -c 32 | xxd
```

Правила:

* бэкап шифруется **до** того, как покидает Mac, и хранится вне его
  (внешний диск, Tailscale-нода, облако);
* раз в квартал — тестовое восстановление в отдельную базу
  (`mongorestore --nsFrom 'revolt.*' --nsTo 'revolt_restore.*'`) и проверка
  числа пользователей/сообщений;
* cron/launchd раз в сутки, с ротацией (7 дневных + 4 недельных);
* `backup/` остаётся в `.gitignore`.

### 8. Гигиена хоста и стека

* **Файрвол macOS выключен.** Включить: `sudo /usr/libexec/ApplicationFirewall/socketfilterfw --setglobalstate on`.
  После включения macOS спросит про входящие для Colima (`gvproxy`/
  `limactl`) — разрешить, иначе отвалятся пробросы 80/443.
* **4 обновления macOS не установлены** (26.7.x/27.0). Обновлять лучше
  отдельным окном: после перезагрузки проверить `docker compose ps` и
  `scripts/checks/verify-after-reboot.sh`.
* **SSH с паролем.** Пока не проверено, что вход по ключу работает,
  `PasswordAuthentication no` включать нельзя — можно потерять доступ.
  Порядок: положить ключ (`ssh-copy-id`), проверить вход, затем в
  `/etc/ssh/sshd_config.d/100-hardening.conf`:

  ```text
  PasswordAuthentication no
  KbdInteractiveAuthentication no
  PermitRootLogin no
  ```

  и `sudo launchctl kickstart -k system/com.openssh.sshd`. Проверить, что
  старая сессия не закрылась, и только потом выходить.
* **Ollama слушает `*:11434` без авторизации** — любой в LAN может гонять
  модели и нагружать Mac. Привязать к loopback:

  ```bash
  launchctl setenv OLLAMA_HOST 127.0.0.1:11434
  # для автозапуска — то же в plist/launchd-задании Ollama, затем перезапуск
  lsof -nP -iTCP:11434 -sTCP:LISTEN     # только 127.0.0.1
  ```

* **LiveKit v1.9.14** при актуальной ветке v1.13.x. Обновлять вместе с
  `livekit.yml` и перезапуском `soundboard` (он читает те же ключи).
* **Логи без ротации** у всех сервисов, кроме `emoji-cache`. Добавить
  `logging: {driver: json-file, options: {max-size: "10m", max-file: "2"}}`.
* **Образы не закреплены** (`caddy`, `mongo:8`, `rabbitmq:4`,
  `valkey/valkey:9-alpine`): `docker compose pull` может незаметно принести
  мажорное обновление. Зафиксировать минорные версии и обновлять осознанно.
* **`~/stoat` — не git-репозиторий.** Конфиги правятся на месте и дрейфуют.
  Держать копию в git (или `git init` + `git diff` перед каждым деплоем),
  чтобы видеть, что именно изменено.
* **Старые устройства Tailscale** (`homeassistant` 34 дня, `tecno-spark` 12,
  `zte-blade` 36) — удалить из админки, чтобы не осталось забытых ключей.
* **8 неиспользованных инвайтов** от 28.11.2026 — отозвать лишние
  (`operations.md`, раздел «Приглашения»).
* **Нет captcha/подтверждения почты.** При `invite_only` это приемлемо;
  включать captcha имеет смысл только если инвайты начнут утекать.

## План работ

Три независимых пакета. Делать по одному, после каждого — проверки и коммит.

### Пакет A — приложение и контейнеры (низкий риск)

- [ ] саундборд: rate limit, семафор `ffmpeg`, ограничение размера каталога
      звуков
- [ ] саундборд: `401` на `/api/preview` и `/api/status`, превью через blob
- [ ] саундборд: `textContent` вместо `innerHTML` в `app.js`
- [ ] `compose.yml`: `no-new-privileges`, `cap_drop`, `read_only`, лимиты,
      ротация логов для всех сервисов
- [ ] `Caddyfile`: HSTS, `X-Frame-Options`, `Referrer-Policy`,
      `Permissions-Policy`, `Cross-Origin-Opener-Policy`, CSP Report-Only
- [ ] `emoji-cache/nginx.conf`: только `^/emoji/<pack>/<code>.svg$`
- [ ] убрать `--cors` у `sirv` и проверить веб- и десктоп-клиент
- [ ] закрепить версии образов
- [ ] проверить: звонок, демонстрация экрана, эмодзи, саундборд, вход

### Пакет B — хост и LAN (средний риск, часть руками)

- [ ] Kali: без `privileged`, порты на `127.0.0.1`, ttyd с паролем
- [ ] Ollama на `127.0.0.1:11434`
- [ ] файрвол macOS включён, Colima разрешён
- [ ] SSH только по ключу (после проверки ключа)
- [ ] обновления macOS + проверка после перезагрузки
- [ ] LiveKit до актуальной ветки
- [ ] `chmod 600` на конфиги с секретами
- [ ] удалить старые устройства Tailscale и лишние инвайты

### Пакет C — база, секреты, бэкапы (высокий риск, окно обслуживания)

- [ ] бэкап перед любыми изменениями (см. §7), проверенный на восстановление
- [ ] Mongo auth + обновление `secrets.env`
- [ ] Redis `requirepass`
- [ ] ротация MinIO и RabbitMQ (пароли + URL в `secrets.env`)
- [ ] разделить сети Docker: `internal` для БД/брокеров, edge для Caddy
- [ ] шифрованные ежедневные бэкапы + ротация + тест восстановления
- [ ] `git init` в `~/stoat` (или деплой из репозитория)

## Регулярные проверки

Раз в месяц:

```bash
# 1. Что реально слушает на хосте
lsof -nP -iTCP -sTCP:LISTEN | awk 'NR>1 {print $1, $2, $9}' | sort -u

# 2. Порты контейнеров
docker ps --format '{{.Names}}\t{{.Ports}}'

# 3. Внешний периметр — с ноутбука/телефона в мобильном интернете, не из
#    домашнего Wi-Fi. Ожидаемо открыты только 443 и медиапорты LiveKit.
nmap -Pn -p 22,80,443,3000,4200,4242,5900,7000,8000,8080,8890,11434,27017 \
  mystoat53382472.duckdns.org

# 4. Заголовки
curl -sI https://mystoat53382472.duckdns.org/ | grep -iE \
  'strict-transport|x-frame|content-security|referrer|permissions'

# 5. Версии и обновления
docker compose images
softwareupdate -l
```

Раз в квартал: тест восстановления из бэкапа, ротация паролей БД, просмотр
<https://github.com/stoatchat/stoatchat/security/advisories> и
<https://github.com/livekit/livekit/security/advisories>.

## Осознанно принятые риски

Пока считаем приемлемыми — пересмотреть, если изменится контекст:

* **Публичный `/soundboard/api/config` и `/api/events`** после пакета A
  остаются без токена: они отдают только список звуков и общую громкость,
  секретов и id каналов там нет.
* **Нет captcha и подтверждения почты** — регистрация закрыта инвайтами.
* **Порты LiveKit открыты в интернет** — иначе не работает WebRTC при
  symmetric NAT. Ограничить по источнику их нельзя.
* **Kali в LAN** — пока контейнер нужен для работы; после пакета B он
  доступен только с самого Mac.
* **Роутер Sagemcom без обновлений** — вендор поддержку закончил, прошивку
  не обновить. Компенсация: закрыть WAN-управление (§1) и держать файрвол на
  Mac включённым (пакет B); тогда из интернета виден только Stoat.

## Что нельзя делать

* Коммитить `livekit.yml`, `secrets.env`, `soundboard.env`, `revcord.env`,
  `certs/`, `acme/`, `backup/`, логи и инвайт-коды. Если секрет попал в
  git — он скомпрометирован, его нужно перевыпустить, а не удалить коммитом.
* Публиковать наружу `3000`, `4200`, `4242`, `5900`, `8080`, `8890`,
  `11434`, `27017`, `6379` — это отладка, а не сервис.
* Запускать контейнеры с `privileged: true` и монтировать
  `/var/run/docker.sock`.
* Делать `docker compose down -v` на рабочем стеке: `-v` удаляет тома с
  базой.
* Включать `PasswordAuthentication no` до того, как проверен вход по ключу.

## История аудита

| Дата | Что сделано | Изменения в стеке |
|---|---|---|
| 2026-11-30 | внешнее сканирование, аудит хоста, контейнеров, конфигов, саундборда, веб-клиента; этот документ | нет, только чтение |
