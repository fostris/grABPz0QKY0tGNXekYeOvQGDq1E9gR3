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
  API, events, autumn, january, gifbox, pushd, soundboard, invites, emoji-cache
  портов на хост не публикуют;
* HTTP отвечает `308` на HTTPS, сертификат валиден;
* API отдаёт `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` и
  rate limit 20 запросов / 10 с;
* Caddy добавляет на все ответы домена `Strict-Transport-Security`,
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`, `Cross-Origin-Opener-Policy` и CSP; с 01.12.2026 CSP
  включён принудительно, заголовок `Server` скрыт;
* `caddy`, `web`, `soundboard`, `invites`, `emoji-cache` работают с
  `no-new-privileges` и урезанными capabilities; у `soundboard`, `invites` и
  `emoji-cache` корневая ФС только для чтения, у всех пяти — лимиты
  памяти/CPU/pids; у перезапущенных 30.11.2026 сервисов включена ротация
  логов (10 МБ × 3 файла на контейнер);
* `invites`: панель и API доступны только `privileged`-пользователю (сессия
  проверяется через `/users/@me`), регистрация проходит через проверку
  срока/счётчика до API, лимит запросов и тела запроса; наружу порт не
  публикуется;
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
* `secrets.env`, `soundboard.env`, `revcord.env`, `livekit.yml`, `Revolt.toml`,
  `.env.web` — права `600`;
* Kali: без `privileged`, порты только на `127.0.0.1`, вход по паролю (не
  пустому), доступ с других своих устройств — через Tailscale и `socat`;
* Ollama слушает только `127.0.0.1:11434`;
* образы приложения закреплены по версии или digest, кроме
  `livekit-server:latest` (других тегов проект не публикует);
* файрвол macOS включён; в разрешённых — sshd, `ssh`/`limactl` (порты
  Colima), `socat` и Tailscale; SSH принимает только ключ (30.11.2026);
  LAN-порты dev-сервисов и ARD закрыты pf-якорем `stoat-lan` (01.12.2026);
* `livekit.yml`, `secrets.env`, `soundboard.env`, `revcord.env`, `certs/`,
  `acme/`, `backup/` и логи исключены из git; в `examples/` только заглушки;
* десктоп-клиент обновляется только после сверки SHA-256 с `.sha256` из
  релиза;
* Colima публикует порты через SSH-проброс, отдельного демона наружу нет.

## Риски

| # | Риск | Уровень | Статус |
|---|---|---|---|
| 1 | SSH роутера доступен из интернета (`dropbear_0.48`) | критический | открыт |
| 2 | Kali: `privileged=true`, ttyd без пароля в LAN | высокий | **исправлен 30.11.2026** |
| 3 | Саундборд: открытые эндпоинты, нет лимитов, XSS | высокий | **исправлен 30.11.2026** |
| 4 | Веб-клиент без HSTS/CSP/анти-clickjacking | средний | **исправлен 30.11.2026; CSP enforcing 01.12.2026** |
| 5 | `/emoji/*` — прокси в чужой CDN по любому пути | средний | **исправлен 30.11.2026** |
| 6 | Пароли БД/Rabbit/MinIO, права на конфиги | средний | частично: права `600`; пароли — пакет C |
| 7 | Бэкапов базы нет | средний | **частично: ежедневный шифрованный бэкап и restore-тест 01.12.2026; копии вне Mac нет** |
| 8 | Гигиена: firewall, обновления, Ollama, SSH, образы, логи | низкий | частично: файрвол, SSH, Ollama, образы, права и логи закрыты; остались обновления macOS |

### 1. SSH роутера смотрит в интернет

На `192.168.0.1:22` (Sagemcom F@st 1744 v4, прошивка `F1744R_V1.66.5`)
отвечает `SSH-2.0-dropbear_0.48`. Это 2011 год: у dropbear этой ветки есть
публичные RCE и ошибки разбора ключей, а брутфорс по паролю идёт круглосуточно.
Это единственный WAN-порт вне Stoat и самая вероятная точка входа в сеть.

Почему это хуже остальных пунктов: за роутером стоит Mac, на котором раньше
был открыт SSH по паролю и не было файрвола (с 30.11.2026 SSH только по ключу,
файрвол включён — см. §8). Успешный вход в роутер всё равно даёт доступ к LAN,
а дальше — к серверу.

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

**Проверено 01.12.2026:** в веб-интерфейсе F@st 1744 v4
(`F1744R_V1.66.5_RTC_20E_832`) пункта SSH/Telnet/Remote Management нет.
ACL WAN разрешает только `web`, `telnet`, `https` и `ping`; IP/Port-фильтр
не влияет на собственный `dropbear` роутера. Тестовые правила ACL и
IP/Port-фильтра удалены. Закрыть 22 можно только на стороне провайдера
(TR-069/прошивка), переводом роутера в bridge со своим роутером или заменой
роутера. До этого риск остаётся открытым.

### 2. Kali: привилегированный контейнер и ttyd без пароля

Контейнер `kali` был запущен с `privileged=true` — это фактически root на
хосте (Mac Studio). При этом `http://<LAN-IP>:4200` (shellinabox) отдавал
`200` без авторизации, `9020` тоже слушал LAN, а `4242` был проброшен на `22`
внутри контейнера, и у `root` стоял **пустой пароль**
(`PermitRootLogin yes`, `PermitEmptyPasswords yes`). Любой, кто попал в Wi-Fi
(или в роутер из §1), получал интерактивный root-терминал.

Что сделано 30.11.2026 (пакет B):

1. Порты только на loopback: `127.0.0.1:4200` (shellinabox),
   `127.0.0.1:4242 → 22` (sshd), `127.0.0.1:9020`, `127.0.0.1:5901` (VNC),
   `127.0.0.1:1194/udp` (OpenVPN). Docker не умеет публиковать порт прямо на
   адрес Tailscale (`cannot assign requested address` — адрес живёт в хостовой
   сети, а не в Colima), поэтому для доступа с других своих устройств на хосте
   работает launchd-задание `local.kali-tailnet`: три `socat`, слушающие
   `<tailnet-ip>:4200/4242/9020` и пробрасывающие их на `127.0.0.1`.
2. `--privileged` заменён на `cap_drop: [ALL]` и точечный набор:
   `NET_ADMIN`, `NET_RAW` (nmap, scapy, туннели), `SYS_PTRACE` (gdb),
   `DAC_OVERRIDE`/`CHOWN`/`SETUID`/`SETGID` (запись в `/kali-data` и сброс
   привилегий у shellinabox). Добавлены `no-new-privileges`,
   `--device /dev/net/tun`, лимиты `--memory 4g --cpus 4 --pids-limit 2048`.
3. Пустой пароль root заменён на случайный; он лежит в
   `~/kali/root-password.txt` с правами `600` (в git не попадает). Пароль
   записан в слой контейнера, поэтому контейнер сохранён как
   `pentest-copilot-kali:secure`: пересоздание из исходного
   `pentest-copilot-kali:latest` вернуло бы пустой пароль.
4. shellinabox требует `SETUID`/`SETGID`: без них он падает на старте
   (`removeGroupPrivileges(): !setresgid`) и порт 4200 молча не открывается.

Как пересоздать (проверено 30.11.2026):

```bash
docker run -d --name kali \
  --restart unless-stopped \
  --network pentest-copilot_default \
  -v $HOME/projects/pentest-copilot/kali-data:/kali-data \
  --device /dev/net/tun \
  --cap-drop ALL \
  --cap-add NET_ADMIN --cap-add NET_RAW --cap-add SYS_PTRACE \
  --cap-add DAC_OVERRIDE --cap-add CHOWN --cap-add SETUID --cap-add SETGID \
  --security-opt no-new-privileges:true --security-opt label=disable \
  --memory 4g --cpus 4 --pids-limit 2048 \
  -p 127.0.0.1:4242:22 -p 127.0.0.1:4200:4200 \
  -p 127.0.0.1:9020:9020 -p 127.0.0.1:5901:5901 \
  -p 127.0.0.1:1194:1194/udp \
  pentest-copilot-kali:secure
```

Проверка: `curl -sI http://<LAN-IP>:4200/` не отвечает, `curl -s
http://127.0.0.1:4200/` отдаёт `200`, `curl -s http://<tailnet-ip>:4200/` —
тоже `200`, `ssh -p 4242 root@<tailnet-ip>` спрашивает пароль (ключей у root
нет). Внутри — `SET`, а не `EMPTY`:
`docker exec kali awk -F: '$1=="root"{print $2}' /etc/shadow`.

Если контейнер нужен редко, его проще останавливать:
`docker stop kali` (порты исчезают вместе с контейнером), `docker start kali`
— вернуть.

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

CSP с 01.12.2026 включён **принудительно**. Политика разрешает `'unsafe-inline'`
и `'unsafe-eval'` для `script-src`, потому что патчи из `web/` добавляют
inline-скрипты; `frame-src` разрешает `https:`, иначе перестают работать
встроенные YouTube/Stoat-эмбеды в сообщениях. Остальные директивы закрыты.
Перед включением Report-Only собирали нарушения 30.11.2026 — при загрузке
клиента и открытии панели саундборда их не было. 01.12.2026 входная страница
проверена headless Chrome: DOM загрузился, ошибок CSP в консоли нет.
Авторизованный клиент, звонок и саундборд после включения нужно проверить
вручную; при поломке достаточно вернуть `Content-Security-Policy-Report-Only`
в `Caddyfile` и перезагрузить Caddy. Ужесточение до nonce вместо
`'unsafe-inline'` — отдельная задача.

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
* `livekit.yml`, `Revolt.toml`, `.env.web` имели права `644` — их читал любой
  процесс и любой локальный пользователь. 30.11.2026 выставлено `600`
  (у `secrets.env`, `soundboard.env`, `revcord.env` было `600` и раньше).
  `stoat.json` остаётся `644`: в нём только публичный адрес API.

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
6. Права: `chmod 600 livekit.yml Revolt.toml .env.web` — сделано 30.11.2026.
   `stoat.json` можно оставить `644`, там нет секретов.
7. Помнить, что `livekit.yml` читает ещё и `soundboard` — после смены ключа
   перезапустить и его.

Проверка:

```bash
docker compose exec -T redis redis-cli ping                    # NOAUTH
docker compose exec -T database mongosh --quiet --eval 'db.adminCommand({listDatabases:1})'  # Unauthorized
ls -l livekit.yml Revolt.toml .env.web                          # -rw-------
```

### 7. Бэкапов базы нет

**Сделано 01.12.2026:** ежедневный шифрованный бэкап базы и конфигов.

* `scripts/setup/setup-backup.sh` создаёт age-ключ (`~/.age/key.txt`, `600`),
  пишет `~/.stoat-backup.env`, ставит launchd-агент `org.stoat.backup` и
  сразу прогоняет бэкап и restore-тест.
* `scripts/backup/backup.sh` делает `mongodump --db revolt`, упаковывает
  конфиги и секреты в `tar.gz`, шифрует оба файла `age` на публичный ключ,
  пишет SHA-256 и хранит **7 дневных + 4 недельных** копии.
* `scripts/backup/restore-test.sh` расшифровывает последний дамп, проверяет
  контрольные суммы, восстанавливает его в отдельную базу `revolt_restore`,
  сверяет число пользователей, каналов, серверов и сообщений и удаляет
  временную базу.
* launchd запускает бэкап ежедневно в **03:30**; логи —
  `logs/backup.log` и `logs/backup.err.log`.
* `OFFSITE_DIR` в `~/.stoat-backup.env` включает `rsync` зашифрованных копий
  на внешний диск или другую машину. Пока не задан: копии вне Mac нет.
* Приватный ключ `~/.age/key.txt` **обязательно хранить вне Mac** (менеджер
  паролей или бумага). Без него зашифрованные копии не восстановить; в сам
  бэкап ключ не попадает.

Проверено 01.12.2026: бэкап создан, контрольные суммы сошлись, restore в
`revolt_restore` дал те же значения, что живая база (4 пользователя,
10 каналов, 2 сервера, 98 сообщений), временная база удалена.

Ручной прогон:

```bash
scripts/setup/setup-backup.sh      # один раз: ключ, конфиг, launchd
scripts/backup/backup.sh           # бэкап сейчас
scripts/backup/restore-test.sh     # проверка восстановлением
```

**Что осталось в пакете C:** копия вне Mac (`OFFSITE_DIR`), пароли MongoDB,
Redis, MinIO и RabbitMQ, разделение Docker-сетей. Бэкап без внешней копии
защищает от ошибки в базе, но не от потери или кражи Mac.

### 8. Гигиена хоста и стека

* **Файрвол macOS включён** (30.11.2026). Проверка:
  `/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate` → `State = 1`.
  В списке разрешённых: `sshd-session`, `sshd-keygen-wrapper`, `/usr/bin/ssh`
  (проброс портов Colima), `limactl`, `socat` (Kali) и `Tailscale.app`;
  stealth mode выключен. После включения проверено: сайт и `/api/` отвечают
  `200` с публичного адреса и через tailnet, Kali `4200` — `200`.
* **Обновления macOS не установлены.** Стоит `26.5.2` (25F84), доступны
  `26.7.3` и `27.2.1` (по данным Apple на 30.11.2026). `softwareupdate -l`
  не получает ответ от сервера Apple (хотя `gdmf.apple.com` отвечает `200`),
  поэтому ставить через *System Settings → General → Software Update*,
  отдельным окном. После перезагрузки — `docker compose ps` и
  `scripts/checks/verify-after-reboot.sh`.
* **SSH только по ключу** (включено 30.11.2026). В
  `/etc/ssh/sshd_config.d/100-hardening.conf`:

  ```text
  PasswordAuthentication no
  KbdInteractiveAuthentication no
  PermitRootLogin no
  ```

  Проверено с Windows: вход по ключу работает, а попытка только с паролем
  получает `Permission denied (publickey)`. Перед выходом из старой сессии
  всегда проверяйте новую.
* **Ollama слушала `*:11434` без авторизации** — любой в LAN мог гонять
  модели и нагружать Mac. Привязано к loopback 30.11.2026 через настройку
  самого приложения: `sqlite3 "~/Library/Application Support/Ollama/db.sqlite"
  'update settings set expose = 0'`, затем перезапуск Ollama. Переменная
  `OLLAMA_HOST` через `launchctl setenv` не помогает: приложение запускает
  `ollama serve` само и перекрывает её. Проверка:
  `lsof -nP -iTCP:11434 -sTCP:LISTEN` → только `127.0.0.1:11434`.
* **LiveKit обновлять некуда.** Проект публикует только `latest`; на
  30.11.2026 digest `latest` совпал с `v1.9.14` (тегов `v1.10+` в
  `ghcr.io/stoatchat/livekit-server` нет). Оставляем как есть и пересматриваем
  при следующем релизе Stoat; `livekit.yml` при этом не меняется.
* **Ротация логов** добавлена в `compose.yml` для всех сервисов
  (`10m` × 3 файла) и применена 30.11.2026 ко всем 18 контейнерам. Следить,
  чтобы `docker system df` не рос за счёт старых контейнеров и образов.
* **Образы закреплены** (30.11.2026): `caddy:2.11.9`,
  `nginx:1.31.10-alpine`, `mongo:8.3.17`, `rabbitmq:4.4.1`,
  `valkey/valkey:9.2.1-alpine`, `pgsty/silo` и `pgsty/mc` — по digest
  (`@sha256:…`, проект публикует только `latest`). `latest` остался только у
  `livekit-server`, потому что других тегов нет. Загрузка из Docker Hub
  напрямую виснет — тянуть через `mirror.gcr.io/...`, `compose.yml` при этом
  не меняется (тег и digest совпадают).
* **Диск.** 30.11.2026 удалены 8 ненужных образов (alpine, node, python,
  searxng, старый certbot) и build cache: внутри Docker освободилось около
  10 ГБ. `df` на хосте не изменился: Docker живёт в образе VM Colima, и файл
  растёт, но не сжимается сам. Смотреть `docker system df` и размер
  `~/.colima`; при необходимости — `colima stop && colima delete` (потеря
  образов и томов, только после бэкапа, пакет C).
* **`~/stoat` — не git-репозиторий.** Конфиги правятся на месте и дрейфуют.
  Держать копию в git (или `git init` + `git diff` перед каждым деплоем),
  чтобы видеть, что именно изменено.
* **Старые устройства Tailscale**: `homeassistant` (34 дня),
  `tecno-spark-20c` (12), `zte-blade-a7-2020ru` (36), `desktop-vl21qma` (10).
  30.11.2026 решено **оставить**: устройства могут понадобиться. Это принятый
  риск — при утере устройства его ключ надо отзывать в админке Tailscale.
* **8 неиспользованных инвайтов** от 28.11.2026 — 30.11.2026 решено
  **оставить**: коды одноразовые, утечки не было, они нужны для приглашений.
* **LAN-порты dev-сервисов закрыты 01.12.2026.** Python-сервисы
  (`8080/8501/8888/8990/9749`) переведены на `127.0.0.1`, Syncthing — на
  `100.76.22.67:22000`. Якорь `stoat-lan` в pf блокирует с LAN TCP
  `3000/7000/8000/8890/3283` и UDP `3283/21027`, пропускает loopback и
  Tailscale. В LAN остались только Stoat, Steam Remote Play `27036` и
  Palworld `8211/udp` — необходимые сценарии. Правило ставится
  `scripts/setup/setup-host-firewall.sh` (sudo), якорь —
  `/etc/pf.anchors/stoat-lan`, автозапуск — launchd `org.stoat.firewall`.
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
      `Permissions-Policy`, `Cross-Origin-Opener-Policy`, CSP (Report-Only →
      enforcing 01.12.2026)
- [x] `emoji-cache/nginx.conf`: только `^/emoji/<pack>/<code>.svg$`,
      healthcheck, `server_tokens off`
- [x] убрать `--cors` у `sirv`
- [x] закрепить Caddy: `docker.io/caddy:2.11.9` вместо `latest`
- [x] проверить: эмодзи, саундборд (панель, поток, превью), вход в веб-клиент
- [x] перезапустить `database`, `redis`, `rabbit`, `livekit`, `voice-ingress`,
      `revcord` — выполнено 30.11.2026, активных звонков не было; после
      пересоздания `rabbit` отдельно пересоздан `events` (иначе он сыпет
      `InvalidChannelState` и события не доходят до клиентов)
- [ ] проверить звонок и демонстрацию экрана после `Permissions-Policy`
      (пользователь проверит вручную)

Замечание по деплою: Caddy резолвит адреса апстримов при старте
(`api:14702`, `web:5000`, …). Если пересоздать контейнер сервиса, Caddy
продолжит стучаться на старый IP, и запросы будут висеть до таймаута. После
`docker compose up -d --no-deps --force-recreate <svc>` нужно пересоздать (или
перезагрузить) `caddy`.

### Пакет B — хост и LAN (средний риск, часть руками) — сделан 30.11.2026, кроме шагов с администратором

- [x] Kali: без `privileged`, порты на `127.0.0.1`, пароль root, доступ по
      Tailscale через `socat`
- [x] Ollama на `127.0.0.1:11434`
- [x] файрвол macOS включён, Colima разрешён (30.11.2026)
- [x] SSH только по ключу (30.11.2026, проверено с Windows)
- [ ] обновления macOS + проверка после перезагрузки — вручную через
      System Settings (стоит 26.5.2, доступны 26.7.3 / 27.2.1)
- [x] LiveKit: проверено, что `latest` = `v1.9.14`; обновлять нечего
- [x] `chmod 600` на конфиги с секретами
- [x] закрепить образы (`nginx`, `mongo`, `rabbitmq`, `valkey`, `silo`, `mc`)
- [x] убрать неиспользуемые образы и build cache
- [x] старые устройства Tailscale и лишние инвайты — рассмотрено, решено
      **оставить** (см. §8): устройства и коды одноразовые, риск принят

Проверка после каждого шага — в тексте §2 и §8; общий контроль:
`docker ps`, `curl -s -o /dev/null -w '%{http_code}' https://<домен>/`,
`curl -s -o /dev/null -w '%{http_code}' https://<домен>/api/`.

### Пакет C — база, секреты, бэкапы (высокий риск, окно обслуживания)

- [x] бэкап перед любыми изменениями (см. §7), проверенный на восстановление
- [ ] Mongo auth + обновление `secrets.env`
- [ ] Redis `requirepass`
- [ ] ротация MinIO и RabbitMQ (пароли + URL в `secrets.env`)
- [ ] разделить сети Docker: `internal` для БД/брокеров, edge для Caddy
- [x] шифрованные ежедневные бэкапы + ротация + тест восстановления
- [ ] копия вне Mac (`OFFSITE_DIR`)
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
* **Образы закреплены по версии или digest**, кроме `livekit-server:latest`:
  это единственный тег, который публикует проект, и его digest сейчас
  совпадает с `v1.9.14`. Обновление LiveKit — вместе со следующим релизом
  Stoat, чтобы не разъехались `livekit.yml` и саундборд.
* **Steam Remote Play (`27036`) и Palworld (`8211/udp`)** остаются доступны
  в LAN: это нужные сценарии владельца. Остальные dev-сервисы закрыты
  loopback/pf, Docker-UI доступны только с Mac и из Tailscale. Пересмотреть,
  если в Wi-Fi появятся чужие устройства или гостевая сеть.
* **Офлайн-устройства в tailnet** (`homeassistant`, `tecno-spark-20c`,
  `zte-blade-a7-2020ru`, `desktop-vl21qma`) оставлены 30.11.2026: могут
  понадобиться. Пока устройство не в сети, его ключ ничего не даёт; при
  продаже/потере — отзывать в админке.
* **Нет captcha и подтверждения почты** — регистрация закрыта инвайтами.
* **Порты LiveKit открыты в интернет** — иначе не работает WebRTC при
  symmetric NAT. Ограничить по источнику их нельзя.
* **Kali доступен с других своих устройств через Tailscale** (`socat` на
  `<tailnet-ip>` → `127.0.0.1`). Порт в LAN не открыт, но кто получит доступ
  к tailnet — получит и root-пароль-защищённый вход. Пароль лежит в
  `~/kali/root-password.txt` (`600`); для постоянной работы лучше ключ и
  отдельный пользователь, а root-login выключить.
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
| 2026-11-30 | пакет A: защита саундборда (лимиты, семафор, квота, авторизация, тикет SSE, blob-превью, XSS), заголовки Caddy (HSTS, CSP Report-Only, `Permissions-Policy`), SVG-only `emoji-cache`, `no-new-privileges`/`cap_drop`/`read_only`/лимиты/ротация логов в `compose.yml`, Caddy закреплён на 2.11.9 | пересозданы все 18 сервисов (включая `database`, `redis`, `rabbit`, `livekit`, `voice-ingress`, `revcord`); после `rabbit` пересоздан `events` |
| 2026-11-30 | пакет B: Kali пересоздан без `privileged` (caps, лимиты, порты на loopback, пароль root, доступ по Tailscale через `socat`), Ollama на loopback, `chmod 600` на `livekit.yml`/`Revolt.toml`/`.env.web`, образы закреплены, удалены 8 ненужных образов и build cache | пересозданы `kali` и `emoji-cache`, после `emoji-cache` — `caddy`; остальные сервисы не трогались |
| 2026-11-30 | пакет B, шаги администратора: файрвол macOS включён (разрешены sshd, `ssh`/`limactl`, `socat`, Tailscale), SSH переведён на вход только по ключу; проверено с Windows — ключ работает, пароль отклоняется, сайт и `/api/` отвечают через публичный адрес и tailnet | сервисы не пересоздавались |
| 2026-12-01 | бэкапы: age-ключ, launchd `org.stoat.backup` в 03:30, ежедневный `mongodump --db revolt` + конфиги, шифрование, SHA-256, 7 дневных + 4 недельных копии; restore-тест в `revolt_restore` (4/10/2/98) прошёл; build cache очищен (2,75 ГБ) | сервисы не пересоздавались |
| 2026-12-01 | CSP переведён из Report-Only в enforcing; входная страница проверена headless Chrome, нарушений CSP нет; остальные заголовки без изменений | `caddy` перезагружен через `caddy reload`, контейнер не пересоздавался |
| 2026-12-01 | LAN: Python-сервисы (8990/9749/8888/8080/8501) переведены на `127.0.0.1`, Syncthing — на Tailscale `100.76.22.67:22000`; pf-якорь `stoat-lan` блокирует с LAN TCP 3000/7000/8000/8890/3283 и UDP 3283/21027, оставляет loopback и Tailscale; launchd `org.stoat.firewall` | сервисы перезапущены; контейнеры Stoat не трогались |
| 2026-12-01 | Проверен веб-интерфейс роутера: пункта SSH/Telnet/Remote Management нет; ACL WAN покрывает только web/telnet/https/ping, IP/Port-фильтр не влияет на собственный dropbear. Тестовые правила ACL и IP-фильтра удалены | роутер не менялся, сессия завершена |
