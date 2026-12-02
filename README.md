# Stoat на своём сервере

Self-hosted [Stoat](https://stoat.chat) (Revolt) на Mac Studio: Docker Compose,
Caddy с Let's Encrypt, LiveKit, серверный саундборд, мост в Discord и патчи
веб-клиента.

Стек рассчитан на небольшой сервер (до ~10 человек) и один домен. Все образы
Stoat имеют сборки `arm64`, эмуляция не нужна.

## Что внутри

| Сервис | Назначение |
|---|---|
| `web`, `api`, `events`, `autumn`, `january`, `gifbox`, `pushd` | сам Stoat |
| `database`, `redis`, `rabbit`, `minio` | MongoDB, Redis, RabbitMQ, S3-хранилище |
| `caddy` | HTTPS, ACME, проксирование `/soundboard`, `/invites`, `/emoji`, LiveKit |
| `livekit`, `voice-ingress` | голос, видео, демонстрация экрана |
| `soundboard` | звуки в голосовой канал (страница и панель в клиенте) |
| `invites` | инвайты: панель владельца в клиенте, срок жизни и лимит использований |
| `emoji-cache` | кэш SVG-эмодзи, чтобы не зависеть от чужого CDN |
| `revcord` | мост Discord ↔ Stoat, профиль `bridge`, включается отдельно |

Патчи веб-клиента лежат в `web/` и применяются к собранному бандлу при старте
контейнера `web`: эмодзи, смена статуса, панель саундборда, русский интерфейс,
свои release notes, шумоподавление DeepFilterNet3, voice changer, данные для
оверлея участников в десктопном клиенте, скрытие сообщений о звонках в чате,
панель управления инвайтами для владельца и локальная громкость каждого
участника голосового канала.

## Структура репозитория

```
.
├── compose.yml              # основной стек
├── Caddyfile, Caddyfile.mac # конфиг Caddy (macOS-вариант с ./certs)
├── Revolt.toml              # конфиг Stoat (создаётся из examples/)
├── livekit.yml              # ключи LiveKit (создаётся из examples/)
├── secrets.env              # секреты Stoat (не коммитится)
├── soundboard.env           # токен бота саундборда (не коммитится)
├── revcord.env              # токены моста (не коммитится)
├── examples/                # шаблоны всех конфигов и env-файлов
├── docs/                    # документация
├── scripts/
│   ├── setup/               # подготовка Mac, launchd
│   ├── deploy/              # запуск compose, revcord, образы
│   ├── backup/              # экспорт и импорт данных
│   ├── certs/               # сертификаты и Caddyfile
│   ├── checks/              # проверки после установки
│   ├── diag/                # разовая диагностика
│   └── invites/             # резервные команды для инвайт-кодов
├── soundboard/              # сервис саундборда и звуки
├── invites/                 # управление инвайтами и проверка при регистрации
├── revcord/                 # Dockerfile моста
├── web/                     # патчи веб-клиента
├── emoji-cache/             # nginx-конфиг кэша эмодзи
├── certs/, acme/            # сертификаты (не коммитятся)
└── backup/                  # бэкапы (не коммитится)
```

Все скрипты сами переходят в корень проекта, поэтому запускать их можно из
любого каталога.

## Быстрый старт

```bash
git clone https://github.com/fostris/grABPz0QKY0tGNXekYeOvQGDq1E9gR3.git stoat
cd stoat

cp examples/livekit.yml.example livekit.yml
cp examples/.env.example .env
cp examples/.env.web.example .env.web
cp examples/Revolt.toml.example Revolt.toml
cp examples/stoat.json.example stoat.json
cp examples/secrets.env.example secrets.env
cp examples/soundboard.env.example soundboard.env

# заполнить домен во всех файлах и секреты в secrets.env / soundboard.env
chmod 600 secrets.env soundboard.env

docker compose up -d
docker compose ps
```

Ключ и секрет в `livekit.yml` должны совпадать с
`REVOLT__API__LIVEKIT__NODES__WORLDWIDE__KEY` и `...__SECRET` в `secrets.env`.
Подробная установка, роутер, автозапуск и перенос с Windows —
в [docs/install.md](docs/install.md).

## Документация

| Документ | О чём |
|---|---|
| [docs/install.md](docs/install.md) | установка, перенос с Windows, роутер, файрвол, автозапуск, откат |
| [docs/operations.md](docs/operations.md) | ежедневные команды, обновления, бэкапы, сертификаты, инвайты |
| [docs/security.md](docs/security.md) | модель угроз, аудит, чек-лист и регулярные проверки |
| [docs/soundboard.md](docs/soundboard.md) | саундборд: страница, панель в клиенте, свои звуки |
| [docs/revcord.md](docs/revcord.md) | мост Discord ↔ Stoat |
| [docs/client.md](docs/client.md) | десктоп-клиент, автообновление, эмодзи, смена статуса, оверлей участников, сообщения о звонках |
| [docs/voice.md](docs/voice.md) | шумоподавление DeepFilterNet3, voice changer, громкость участников |
| [docs/i18n.md](docs/i18n.md) | русский интерфейс: каталог, патч строк, даты и длительности |
| [docs/troubleshooting.md](docs/troubleshooting.md) | микрофон, демонстрация экрана, звук в звонке |

## Эксплуатация в двух командах

```bash
docker compose ps
docker compose logs --tail=50 web
```

Проверка снаружи:

```bash
curl -s https://mystoat53382472.duckdns.org/api/ -o /dev/null -w '%{http_code}\n'
curl -s https://mystoat53382472.duckdns.org/soundboard/api/health
```

## Текущий инстанс

* домен: `mystoat53382472.duckdns.org` (DuckDNS, публичный IP домашней сети);
* хост: Mac Studio, macOS + Colima, проброс 80/443/7881/5349 и UDP
  51000–51020 на роутере;
* версия API: Stoat v0.16.5;
* HTTPS-сертификат продлевается `scripts/certs/renew-cert.sh` через launchd.

## Безопасность

В репозиторий не попадают `livekit.yml`, `secrets.env`, `soundboard.env`,
`revcord.env`, `certs/`, `acme/`, `backup/` и логи. В `examples/` лежат только
шаблоны с заглушками. Если секрет всё же попал в git — считайте его
скомпрометированным и перевыпустите.

Модель угроз, результаты последнего аудита, чек-лист исправлений и команды для
регулярных проверок — в [docs/security.md](docs/security.md).

## Лицензия

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0).

Проект — модифицированное сетевое приложение, поэтому по §13 лицензии
исходники доступны всем, кто им пользуется:
<https://github.com/fostris/grABPz0QKY0tGNXekYeOvQGDq1E9gR3>.
