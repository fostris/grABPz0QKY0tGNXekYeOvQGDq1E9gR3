# Установка и перенос на Mac

> Развёртывание стека на Mac Studio и история переезда с Windows.
> Навигация: [README](../README.md).

Если ставите сервер с нуля, начните с быстрого старта в [README](../README.md),
затем используйте разделы 1 и 4–7. Разделы 0, 2, 3 и 8 описывают переезд
с Windows и нужны только при миграции.

## 0. Что изменится по сравнению с Windows

| Windows + WSL | Mac + Colima |
|---|---|
| `netsh portproxy` для 80/443/7881/5349 | не нужен: Docker публикует порты на интерфейс Mac |
| Python-релей UDP 51000–51100 | не нужен: Colima пробрасывает UDP сам |
| состояние сервисов в `./data/*` (bind mount) | именованные тома `stoat_db`, `stoat_minio`, `stoat_rabbit` (в VM нельзя выставить UID контейнера) |
| сертификат в `/etc/letsencrypt` | копия в `~/stoat/certs` |
| продление через `certbot.timer` | `scripts/certs/renew-cert.sh` + launchd (certbot в контейнере) |
| диапазон медиа 51000–51100 | 51000–51020 (меньше пробросов в user-mode сети Colima) |

Домен DuckDNS не меняется — публичный IP тот же (роутер тот же).
Сертификат переносится файлами, новая выдача в Let's Encrypt не запрашивается.

**Порты 80 и 443 на Mac должны быть свободны.** Colima пробрасывает их через
`ssh -L`, и если хост-порт занят, проброс молча не создаётся (в
`~/.colima/_lima/colima/ha.stderr.log` будет `failed to set up forwarding tcp
port 443`). В этом конкретном случае 443 держал `tailscale serve` (мёртвый
прокси на `127.0.0.1:3080`) — снят командой `tailscale serve reset`.
Проверка: `lsof -nP -iTCP:443 -sTCP:LISTEN` должен показать `ssh` (это и есть
проброс Colima).

**Windows после переноса — только клиент.** Остатки прежнего сервера сняты
(28.11.2026): задача планировщика `StoatNet` (поднимала WSL и compose при
входе), задача и процесс `StoatUdpRelay`, все правила
`netsh interface portproxy` (80/443/7881/5349), правила брандмауэра `Stoat*`;
WSL остановлен. Проверка, что на ПК ничего серверного не осталось:

```powershell
Get-ScheduledTask | Where-Object TaskName -match 'Stoat'   # пусто
netsh interface portproxy show v4tov4                      # пусто
Get-NetFirewallRule -DisplayName 'Stoat*'                  # пусто
Get-NetTCPConnection -State Listen | ? LocalPort -in 80,443,7881,5349  # пусто
```

При этом `https://<домен>/` и `/api/` отвечают `200`: значит, трафик идёт на
Mac, а не на ПК. Старая копия `~/stoat` в WSL тоже удалена (28.11.2026,
освободилось 7 МБ): в `/home/user` остались только конфиги, данных Stoat там
больше нет.

---

## 1. Подготовка Mac (5 минут)

```bash
# Docker CLI должен смотреть в Colima
colima status
docker info

# Если VM ещё не настроена под нагрузку — дать ей ресурсы
colima stop
colima start --cpu 4 --memory 6 --disk 60
```

`colima status` должен показать `running`. Порт 80/443 на Mac'е не должен быть
занят (`sudo lsof -nP -iTCP:80 -sTCP:LISTEN` — пусто).

Узнать LAN-IP Mac'а:

```bash
ipconfig getifaddr en0     # Wi-Fi
ipconfig getifaddr en1     # Ethernet, если подключён кабелем
```

Этот адрес понадобится в роутере (шаг 4).

---

## 2. Снять бэкап на старом ПК (сервер недоступен ~1 минуту)

В WSL:

```bash
wsl -d Ubuntu -- bash /mnt/d/ai/ds-self/stoat-mac/scripts/backup/export.sh
```

Скрипт останавливает стек, аккуратно упаковывает Mongo/MinIO/RabbitMQ, конфиги,
`secrets.env`, `assets`, `acme` и сертификаты в
`D:\ai\ds-self\stoat-mac\backup\*.tgz`, затем поднимает стек обратно.
В конце он печатает `STAMP=...` — это имя нужно на следующем шаге.

Данные маленькие (единицы мегабайт), переносить можно AirDrop'ом, флешкой или
общей папкой.

---

## 3. Развернуть на Mac

Скопировать на Mac папку `stoat-mac` целиком (скрипты + `backup/*.tgz`) и
положить её в `~/stoat`, затем:

```bash
cd ~/stoat
chmod +x scripts/backup/import.sh scripts/certs/renew-cert.sh scripts/backup/export.sh
scripts/backup/import.sh 20261128-0030        # STAMP из шага 2
```

Скрипт распакует конфиги и сертификат, поправит пути в конфиге продления,
зальёт данные в тома и поднимет стек. В конце — `docker compose ps`
(должно быть 17 запущенных контейнеров; `revcord` добавляется отдельно, если
включён мост).

Важно: в бандле из старого проекта `Caddyfile` и `livekit.yml` содержат пути
`/etc/letsencrypt/...`. Импорт после распаковки накладывает маковские версии
(`Caddyfile.mac`, `livekit.mac.yml`) — они смотрят в `./certs`. Если правите
конфиг на Mac, правьте именно `Caddyfile.mac` (и `livekit.mac.yml`), иначе
при следующем импорте правки потеряются.

Проверка до переключения роутера, локально:

```bash
D=mystoat53382472.duckdns.org
curl -sk --resolve "$D:443:127.0.0.1" "https://$D/api/" -o /dev/null -w '%{http_code}\n'   # 200
curl -sk --resolve "$D:443:127.0.0.1" "https://$D/" -o /dev/null -w '%{http_code}\n'       # 200
```

`-H 'Host: ...'` тут не подходит: без правильного SNI Caddy не отдаёт сайт,
нужен именно `--resolve`.

---

## 4. Роутер (Sagemcom F@st 1744 v4)

Публичный IP и DuckDNS не меняются. Нужно только перенаправить правила с
`<IP старого ПК>` на LAN-IP Mac'а (`<LAN-IP Mac>`). Адреса в этом разделе —
плейсхолдеры, подставьте значения своей сети:

| Имя | Протокол | Внешний порт | → адрес |
|---|---|---|---|
| stoatweb | TCP | 80 | IP Mac'а |
| stoathttps | TCP | 443 | IP Mac'а |
| stoatvoice | TCP | 7881 | IP Mac'а |
| stoaturn | TCP | 5349 | IP Mac'а |
| stoatmedia | UDP | **51000–51020** | IP Mac'а |

Обратите внимание: диапазон UDP меняется со 51000–51100 на 51000–51020.
И желательно закрепить адрес Mac'а (DHCP reservation), чтобы он не «уехал».

После сохранения правил доступность снаружи проверять **с мобильного интернета,
не из домашнего Wi-Fi** (роутер не умеет hairpin для UDP).

---

## 5. Файрвол macOS

Файрвол включён 30.11.2026. В списке разрешённых — `sshd-keygen-wrapper`,
`ssh` (через него Colima публикует 80/443), `limactl`, `socat` и Tailscale:
без них после включения отвалятся сайт, SSH и Kali. Если macOS спросит про
входящие для нового процесса — разрешить. Проверить:

```bash
/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate
/usr/libexec/ApplicationFirewall/socketfilterfw --listapps
```

---

## 6. Автозапуск

* **Colima при входе в систему** — уже настроено агентом
  `~/Library/LaunchAgents/com.colima.autostart.plist`, который вызывает
  `/opt/homebrew/bin/colima-autostart.sh` (`colima stop --force` + `colima start`
  с `vz`/`virtiofs`). Проверено перезапуском VM: все контейнеры (и stoat, и
  чужие проекты) возвращаются сами, пробросы портов пересоздаются.

  Альтернатива — `brew services start colima` (тогда агент выше лучше выгрузить,
  чтобы не стартовали дважды).

* **Продление сертификата** (раз в сутки в 04:15) — уже установлено:

  ```bash
  sed "s/YOURNAME/$(whoami)/g" scripts/setup/org.stoat.certbot.plist > ~/Library/LaunchAgents/scripts/setup/org.stoat.certbot.plist
  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/scripts/setup/org.stoat.certbot.plist
  launchctl list | grep stoat          # org.stoat.certbot
  ```

  Проверка вручную: `scripts/certs/renew-cert.sh` (напишет `nothing to renew`, сертификат
  действует до 2027-02-25; перезапуск caddy/livekit происходит только если
  файл сертификата реально изменился).

---

## 7. Проверка после переезда

1. С телефона по мобильному интернету: `https://mystoat53382472.duckdns.org/` — открывается, вход работает.
2. Голосовой канал: звук в обе стороны, экран/камера.
3. Логи: `docker compose logs --tail=50 livekit` — есть `participant active`,
   в кандидатах либо `udp`, либо TURN на 5349.
4. Перезагрузка Mac → после входа в систему сайт поднимается сам.

---

## 8. Откат

Старый ПК не трогаем, пока Mac не проверен:

* вернуть в роутере адрес `<IP старого ПК>` и диапазон UDP 51000–51100;
* на ПК: `wsl -d Ubuntu -- bash -lc 'cd /home/user/stoat && docker compose start'`
  (там снят автозапуск: у всех контейнеров `restart=no`, поэтому после
  перезагрузки Windows старый инстанс сам не поднимется — это сделано
  специально, чтобы базы не разъехались).

Одновременно два инстанса не запускать: общая база разъедется.

### Текущее состояние (после переезда)

* Роутер: все пять правил (`stoatweb`, `stoathttps`, `stoatvoice`, `stoaturn`,
  `stoatmedia`) указывают на `<LAN-IP Mac>`; `stoatmedia` — UDP 51000–51020.
* ПК: стек остановлен, автозапуск снят (`restart=no`), задачи
  `StoatNet`/`StoatUdpRelay` остались, но больше ничего не обслуживают.
* Mac: стек работает, данные и сессии перенесены, продление сертификата и
  автозапуск Colima настроены.
* Адрес Mac'а выдаётся по DHCP (`en0`, MAC `<MAC en0>`).
  В прошивке роутера (F1744R_V1.66.5) страницы DHCP-резервации в меню нет,
  поэтому адрес лучше закрепить на самой машине: Системные настройки → Сеть →
  Ethernet → «Использовать вручную» (IP `<LAN-IP Mac>`, маска 255.255.255.0,
  шлюз `<IP роутера>`, DNS `<IP роутера>`). Иначе после смены адреса проброс
  портов перестанет попадать на Mac.

---
