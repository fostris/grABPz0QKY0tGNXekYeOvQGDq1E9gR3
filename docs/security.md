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
* Caddy добавляет на все ответы домена `Strict-Transport-Security`,
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`, `Cross-Origin-Opener-Policy` и CSP в режиме
  Report-Only; заголовок `Server` скрыт;
* `caddy`, `web`, `soundboard`, `emoji-cache` работают с
  `no-new-privileges` и урезанными capabilities; у `soundboard` и
  `emoji-cache` корневая ФС только для чтения, у всех четырёх — лимиты
  памяти/CPU/pids; у перезапущенных 30.11.2026 сервисов включена ротация
  логов (10 МБ × 3 файла на контейнер);
* саундборд: `/api/preview`, `/api/status`, `/api/voice`, изменения и поток
  событий требуют сессию Stoat (поток — по короткоживущему тикету); есть
  rate limit по IP, семафор `ffmpeg` (2 одновременно) и квота на каталог
  звуков (300 файлов / 500 МБ); `app.js` собирает сообщения об ошибках через
  `textContent`;
* `/emoji/*` пропускает только `^/emoji/<pack>/<code>.svg$`, остальное —
  `404`; флаг `--cors` у `sirv` убран;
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
| 3 | Саундборд: открытые эндпоинты, нет лимитов, XSS | высокий | **исправлен 30.11.2026** |
| 4 | Веб-клиент без HSTS/CSP/анти-clickjacking | средний | **исправлен 30.11.2026** |
| 5 | `/emoji/*` — прокси в чужой CDN по любому пути | средний | **исправлен 30.11.2026** |
| 6 | Пароли БД/Rabbit/MinIO, права на конфиги | средний | открыт |
| 7 | Бэкапов базы нет | средний | открыт |
| 8 | Гигиена: firewall, обновления, Ollama, LiveKit, логи | низкий | частично: ротация логов включится после перезапуска, остальное открыто |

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

Что сделано 30.11.2026 (пакет A):

1. Лимиты по IP (`rateLimit()` в `server.js`, адрес берётся из
   `X-Forwarded-For`, который ставит Caddy): `/api/preview` 30/мин,
   `/api/play` 30/мин, `/api/status` и `/api/voice` 120/мин, загрузка
   `/api/sounds` 40/час, правка/удаление 60/мин, тикет потока 30/мин.
   Ответ `429` с `Retry-After`.
2. Семафор на `toPcm()`: 2 конвертации одновременно, очередь 24, ожидание
   20 с и `503` по таймауту. Каталог звуков ограничен 300 файлами / 500 МБ
   (`507`).
3. Авторизация: `/api/preview`, `/api/status`, `/api/voice` и все мутации
   требуют `X-Session-Token`. Проверка кэшируется на 60 с
   (`requireUserCached`), иначе опрос статуса каждые 4 с бил бы в API.
4. Поток SSE: `EventSource` не умеет заголовки, поэтому страница берёт
   HMAC-тикет на `/api/events/ticket` (живёт 2 минуты) и подключается к
   `/api/events?ticket=…`. Токен сессии не попадает в URL и логи; при обрыве
   клиент переподключается уже с новым тикетом. Одновременно не больше 64
   потоков, по 8 на IP.
5. Превью: `app.js` и патч в клиенте качают WAV через `fetch` с заголовком и
   играют из `URL.createObjectURL(blob)`; объект освобождается в
   `stopPreview()`.
6. XSS: текст ошибки собирается через `createElement`/`textContent`.
7. Docker: `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]`,
   `read_only: true` + `tmpfs: /tmp`, `pids: 256`, `cpus: 1.5`,
   `memory: 768M`. Оставлена одна capability — `DAC_OVERRIDE`: каталог
   `soundboard/sounds` и том `/cache` принадлежат пользователю Mac (501), и
   без неё root в контейнере не запишет туда файл. Запуск от отдельного
   пользователя отложен: это требует согласованного изменения прав на
   bind-монтирования и том кэша.
8. `livekit.yml` по-прежнему монтируется только для чтения.

Проверка после (выполнено 30.11.2026):

```bash
D=mystoat53382472.duckdns.org

# без токена — отказ
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/status"           # 401
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/preview?id=<id>"  # 401
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/events"           # 401
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/events/ticket"    # 401
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/soundboard/api/config"           # 200 (осознанно)

# с токеном — лимит срабатывает после 30 запросов
TOKEN=<токен сессии Stoat>
for i in $(seq 1 40); do
  curl -s -o /dev/null -w '%{http_code} ' -H "x-session-token: $TOKEN" \
    "https://$D/soundboard/api/preview?id=<id>&volume=0"
done; echo                                                                           # 200 … 429
```

Эти проверки прогнаны 30.11.2026: `401` на всех защищённых путях, тикет
выдаётся, поток по тикету отдаёт событие `sounds`, битый тикет — `401`,
превью с токеном — `200 audio/wav`. Заодно проверено в браузере: кнопка
саундборда в клиенте появляется после входа, панель открывается, звук
виден.

### 4. Веб-клиент без защитных заголовков

Статика (`/`) отдаётся без `Strict-Transport-Security`, без CSP и без
`X-Frame-Options` (у API они есть, у HTML — нет). Плюс
`Access-Control-Allow-Origin: *`: это не уязвимость сама по себе, но лишнее
разрешение.

Последствия: сайт можно встроить в `<iframe>` (clickjacking), а любая XSS —
наша из §3 или найденная в самом Stoat — сразу уводит токен сессии, потому что
CSP её не ограничивает.

Что сделано 30.11.2026 (пакет A) — блок `header` в `Caddyfile`, сразу после
`tls`, так что он применяется ко всем ответам сайта:

```caddyfile
	header {
		Strict-Transport-Security "max-age=15552000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "SAMEORIGIN"
		Referrer-Policy "strict-origin-when-cross-origin"
		Permissions-Policy "geolocation=(), payment=(), usb=(), microphone=(self), camera=(self), display-capture=(self)"
		Cross-Origin-Opener-Policy "same-origin"
		Content-Security-Policy-Report-Only "default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: data: blob:; worker-src 'self' blob:; frame-src 'self'"
		-Server
	}
```

`X-Frame-Options` не мешает десктоп-клиенту: Avia грузит приложение
`BrowserWindow.loadURL(...)` как обычную страницу, а не в `<iframe>`.

Важно: в `Permissions-Policy` **разрешены** `microphone`, `camera` и
`display-capture` для своего origin — иначе перестанут работать звонки и
демонстрация экрана. `geolocation`, `payment` и `usb` запрещены.

CSP включён в режиме `Report-Only`: патчи из `web/` добавляют inline-скрипты,
поэтому сначала собираем нарушения в консоли (при загрузке клиента и открытии
панели саундборда 30.11.2026 их не было), потом можно ужесточать и включать
принудительно. Для этого понадобится либо `'unsafe-inline'` в `script-src`,
либо nonce — это отдельная задача.

`Access-Control-Allow-Origin: *` давал флаг `--cors` у `sirv` в `compose.yml`;
он убран — SPA и десктоп-клиент ходят на тот же origin.

Проверка (выполнено 30.11.2026 — все заголовки на месте, `Server` скрыт):

```bash
D=mystoat53382472.duckdns.org
curl -sI "https://$D/" | grep -iE \
  'strict-transport|x-frame|content-security|referrer|permissions|cross-origin-opener|^server'
```

### 5. `/emoji/*` как прокси в чужой CDN

`emoji-cache/nginx.conf` проксирует в `static.stoat.chat` **любой** путь
(`location /`), а Caddy отдаёт этот сервис по `/emoji/*`. То есть наш домен
превращается в прокси к чужому CDN: чужой трафик идёт с нашего IP, а
неожиданные пути могут вернуть неожиданный ответ.

Что сделано 30.11.2026:

```nginx
		# только SVG эмодзи: /emoji/twemoji/1f600.svg, /emoji/fluent-3d/...
		location ~ ^/emoji/[a-z0-9-]+/[a-z0-9-]+\.svg$ {
			# ...текущая логика прокси и кэша...
		}

		location / {
			return 404;
		}
```

Версия nginx в ответах скрыта (`server_tokens off`). Контейнер получил
`read_only`, `cap_drop: [ALL]`, лимиты и healthcheck на внутренний
`/healthz` — при первом заходе выяснилось, что без `SETUID`/`SETGID` мастер
не может опустить воркеры до пользователя `nginx` и они молча умирают (внешне
контейнер «работает», запросы висят до таймаута). Поэтому у него оставлены
ровно `CHOWN`, `SETUID`, `SETGID`, а healthcheck теперь видит такую поломку.

Проверка (выполнено 30.11.2026):

```bash
D=mystoat53382472.duckdns.org
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/emoji/twemoji/1f600.svg"   # 200
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/emoji/foo/bar.png"          # 404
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
* **Ротация логов** добавлена в `compose.yml` для всех сервисов
  (`10m` × 3 файла). Применилась 30.11.2026 к пересозданным контейнерам;
  у `database`, `redis`, `rabbit`, `livekit`, `voice-ingress` и `revcord`
  она включится после их перезапуска (пакет A, последний шаг). До этого
  `docker system df` будет показывать рост.
* **Образы закреплены не все**: Caddy — `docker.io/caddy:2.11.9`; `nginx:alpine`,
  `mongo:8`, `rabbitmq:4`, `valkey/valkey:9-alpine`, `pgsty/silo` пока по
  плавающим тегам. `docker compose pull` может незаметно принести мажорное
  обновление. Зафиксировать остальные — в пакете B, вместе с обновлениями.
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

### Пакет A — приложение и контейнеры (низкий риск) — сделан 30.11.2026

- [x] саундборд: rate limit, семафор `ffmpeg`, ограничение размера каталога
      звуков
- [x] саундборд: `401` на `/api/preview`, `/api/status`, `/api/voice`,
      мутациях; поток событий по тикету; превью через blob
- [x] саундборд: `textContent` вместо `innerHTML` в `app.js`
- [x] `compose.yml`: `no-new-privileges`, `cap_drop`, `read_only`, лимиты,
      ротация логов
- [x] `Caddyfile`: HSTS, `X-Frame-Options`, `Referrer-Policy`,
      `Permissions-Policy`, `Cross-Origin-Opener-Policy`, CSP Report-Only
- [x] `emoji-cache/nginx.conf`: только `^/emoji/<pack>/<code>.svg$`,
      healthcheck, `server_tokens off`
- [x] убрать `--cors` у `sirv`
- [x] закрепить Caddy: `docker.io/caddy:2.11.9` вместо `latest`
- [x] проверить: эмодзи, саундборд (панель, поток, превью), вход в веб-клиент
- [ ] перезапустить `database`, `redis`, `rabbit`, `livekit`, `voice-ingress`,
      `revcord`, чтобы ротация логов и `no-new-privileges` применились и к ним
      (нужно короткое окно: перезапуск LiveKit обрывает активные звонки)
- [ ] проверить звонок и демонстрацию экрана после `Permissions-Policy`

Замечание по деплою: Caddy резолвит адреса апстримов при старте
(`api:14702`, `web:5000`, …). Если пересоздать контейнер сервиса, Caddy
продолжит стучаться на старый IP, и запросы будут висеть до таймаута. После
`docker compose up -d --no-deps --force-recreate <svc>` нужно пересоздать (или
перезагрузить) `caddy`.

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

* **Публичный `/soundboard/api/config`** остаётся без токена: клиент читает
  его ещё до входа, а внутри только список звуков, их громкость и
  `maxUploadMb` — секретов и id каналов нет. `/api/status`, `/api/voice` и
  поток `/api/events` теперь требуют сессию (поток — по тикету).
* **Часть capabilities оставлена**: `caddy` — `NET_BIND_SERVICE` (порты
  80/443) и `DAC_OVERRIDE` (запись в `./data/caddy-*`, владелец 501);
  `soundboard` — `DAC_OVERRIDE` (запись в `./soundboard/sounds` и том
  `/cache`); `emoji-cache` — `CHOWN`, `SETUID`, `SETGID` (сброс воркеров до
  пользователя `nginx`). Остальные capability сняты, у всех четырёх есть
  `no-new-privileges`. Переход на непривилегированных пользователей — пакет C,
  вместе с правами на bind-монтирования.
* **Не все образы закреплены**: Caddy закреплён на `2.11.9` (он терминирует
  TLS), а `nginx:alpine`, `mongo:8`, `rabbitmq:4`, `valkey:9-alpine`,
  `pgsty/silo` пока ходят по плавающим тегам. Пиннинг остальных — вместе с
  обновлениями в пакете B, чтобы не менять полстека за один раз.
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
| 2026-11-30 | пакет A: защита саундборда (лимиты, семафор, квота, авторизация, тикет SSE, blob-превью, XSS), заголовки Caddy (HSTS, CSP Report-Only, `Permissions-Policy`), SVG-only `emoji-cache`, `no-new-privileges`/`cap_drop`/`read_only`/лимиты/ротация логов в `compose.yml`, Caddy закреплён на 2.11.9 | пересозданы `soundboard`, `web`, `caddy`, `emoji-cache` и stateless-сервисы; база, Redis, RabbitMQ, LiveKit, `voice-ingress`, `revcord` ждут окна перезапуска |
