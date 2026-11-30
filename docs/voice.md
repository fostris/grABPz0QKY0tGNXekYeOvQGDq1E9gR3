# Голос: шумоподавление DeepFilterNet3

> Четвёртый режим подавления шума микрофона в настройках клиента, целиком на
> нашем домене: WASM-модель DeepFilterNet3 вместо RNNoise с чужого CDN.
> Навигация: [README](../README.md).

## Зачем

В веб-клиенте Stoat есть три режима шумоподавления:

| Режим | Что делает |
|---|---|
| `disabled` | ничего, звук идёт как есть |
| `browser` | включает `noiseSuppression` и `voiceIsolation` в `getUserMedia` (силами браузера) |
| `enhanced` | RNNoise в AudioWorklet, файлы тянутся с `cdn.jsdelivr.net` |

`enhanced` — режим по умолчанию, но его worklet и WASM лежат на jsDelivr. С
нашей сети чужой CDN отвечает нестабильно (та же история, что с эмодзи), а
качество RNNoise на фоне DeepFilterNet3 скромное. Поэтому добавлен четвёртый
режим — **DeepFilterNet3**: нейросетевое шумоподавление в WASM, файлы которого
раздаёт сам контейнер `web`. Он не заменяет `enhanced` и не включается
автоматически: это отдельный пункт в списке.

## Как включить

Настройки пользователя → **Голос и видео** → **Подавление шума** →
**DeepFilterNet3**.

Режим применяется сразу, без переподключения к каналу: клиент при смене
настройки перезапускает микрофонную дорожку, а патч на этом перезапуске
пересобирает обработчик. При следующем входе в звонок выбор сохраняется
(значение `deepfilter` добавлено в валидатор настроек).

Первый переход на режим скачивает модуль, worklet, worker и два WASM-файла
(~18 МБ суммарно). Дальше браузер держит их в HTTP-кэше; Caddy отдаёт
`no-cache`, поэтому после обновления файлов клиент получит новую версию, а не
старую копию.

## Как устроено

Патч — `web/dfn-patch.js`, монтируется в контейнер `web` и запускается на
каждом старте последним, после `i18n-patch.js` (см. `web.command` в
`compose.yml`). Он делает пять вещей:

1. **Копирует ассеты** из `web/dfn/` в `dist_injected/dfn/`, чтобы sirv отдавал
   их по `/dfn/...` с нашего домена.
2. **Вставляет обёртку** `window.__stoatDfnWrap(settings, CEe)` в начало
   entry-бандла. Обёртка — это `TrackProcessor` для LiveKit:
   - для `disabled` / `browser` / `enhanced` создаёт штатный `CEe` и
     делегирует ему `init` / `restart` / `destroy` (и `onPublish`, если он
     есть);
   - для `deepfilter` создаёт `AudioPipelineTrackProcessor` из
     `@cc-livekit/audio-pipeline-plugin` со стадией `denoise: "deepfilternet"`.
3. **Добавляет значение** `deepfilter` в список допустимых значений настройки
   (`const iOe=[...]`) и пункт в объект опций селекта.
4. **Подменяет конструктор**: `this.voiceProcessor=new CEe(this.#e)` →
   `this.voiceProcessor=window.__stoatDfnWrap(this.#e,CEe)`.
5. **Поднимает ревизии** entry-бандла в `index.html` и `serviceWorker.js`
   (и ревизии чанков, которые импортируют entry), иначе PWA с установленным
   service worker продолжил бы отдавать старую копию файла с тем же именем.

Схема звука в режиме `deepfilter`:

```
микрофон (MediaStreamTrack)
  → GainNode (inputVolume, опрашивается каждые 250 мс)
  → AudioPipelineWorklet.js
  → AudioPipelineWorker.js + deepfilter.wasm
  → processedTrack
  → sender LiveKit
```

Штатный `CEe` применяет `inputVolume` сам, а у плагина DeepFilterNet3 gain-стадии
нет, поэтому громкость входа реализована отдельным `GainNode`. Остальные
настройки (`echoCancellation`, `autoGainControl`) по-прежнему применяются к
исходной дорожке браузером.

Переключение режимов идёт через `restart`: клиент при изменении
`noiseSupression` вызывает `restartTrack()`, LiveKit вызывает
`processor.restart({track, audioContext, ...})` и затем берёт новый
`processedTrack` для sender. Обёртка в этот момент либо пересобирает DeepFilter
(с новым gain), либо создаёт штатный `CEe` — поэтому смена режима не требует
выходить из звонка.

### Если DeepFilterNet3 не запустился

Ошибка загрузки модуля/WASM, отсутствие `AudioWorklet` или нехватка памяти
попадают в `catch`: в консоль пишется
`[dfn] DeepFilterNet3 could not start; the built-in processor is used instead`,
сессия помечается как `failed`, и обёртка отдаёт штатный `CEe` (в режиме
`deepfilter` он работает как обычный тракт с усилением, без RNNoise). Звонок не
ломается. Флаг живёт до перезагрузки страницы: чтобы попробовать снова, обновите
клиент. Это осознанный компромисс — молчаливая подмена режима хуже, чем
предсказуемый fallback.

Штатный `CEe` при инициализации всегда тянет RNNoise с jsDelivr, даже когда
выбран режим без RNNoise. Если недоступен и он, в консоль пишется
`[dfn] built-in voice processor failed; using a plain gain track`, и обёртка
отдаёт простую дорожку только с `GainNode` по `inputVolume`: микрофон
продолжает работать, хотя шумоподавления в этой сессии уже не будет. После
такого второго fallback перезапуск дорожки остаётся в режиме усиления и не
повторяет загрузку с jsDelivr.

## Файлы

| Файл | Назначение | Размер |
|---|---|---|
| `web/dfn-patch.js` | патч бандла и обёртка | ~14 КБ |
| `web/dfn/audio-pipeline.js` | `@cc-livekit/audio-pipeline-plugin` 1.1.17 (ESM) | ~57 КБ |
| `web/dfn/AudioPipelineWorklet.js` | AudioWorklet конвейера | ~10 КБ |
| `web/dfn/AudioPipelineWorker.js` | Worker с WASM-инференсом | ~43 КБ |
| `web/dfn/deepfilter.wasm` | модель DeepFilterNet3 | ~16,6 МБ |
| `web/dfn/rnnoise.wasm` | RNNoise, плагин грузит его при инициализации | ~1,6 МБ |
| `web/dfn/LICENSE`, `README.md` | лицензия и происхождение | — |

`web/dfn/README.md` фиксирует версию пакета и источники. `*.wasm` помечены в
`.gitattributes` как двоичные, чтобы git не пытался их диффить.

## Проверка

Снаружи:

```bash
curl -sI https://mystoat53382472.duckdns.org/dfn/audio-pipeline.js
# 200, application/javascript

curl -sI https://mystoat53382472.duckdns.org/dfn/deepfilter.wasm
# 200, application/wasm, ~16,6 МБ

curl -s https://mystoat53382472.duckdns.org/ | grep -o 'assets/index-[^"]*\.js[^"]*'
# ...?v=soundboard-patch-17+i18n-patch-7+dfn-patch-1

curl -s https://mystoat53382472.duckdns.org/serviceWorker.js | grep -c 'dfn-patch-1'
```

В браузере/десктоп-клиенте:

```js
window.__stoatDfnPatch === true
// в списке «Подавление шума» четыре пункта, последний — DeepFilterNet3
```

Во вкладке Network при первом включении режима должны появиться
`/dfn/audio-pipeline.js`, `/dfn/AudioPipelineWorklet.js`,
`/dfn/AudioPipelineWorker.js`, `/dfn/rnnoise.wasm` и `/dfn/deepfilter.wasm`.
В консоли не должно быть `[dfn] ... could not start`.

В логах контейнера:

```bash
docker compose logs --tail=20 web | grep 'dfn patch'
# dfn patch: assets copied to /app/dist_injected/dfn
# dfn patch: index-XXXXXXXX.js; setting=yes; ui=yes; processor=yes; service worker revisions bumped: 2
```

## Обслуживание

- **Обновление образа `web`.** Ничего делать не нужно: `inject.js` заново
  создаёт `dist_injected`, патч применяется к свежему бандлу. Если minified
  якорь исчезнет, в логе будет `dfn patch: WARNING ...`, а клиент продолжит
  работать без нового режима — проверяйте строку `dfn patch:` после обновлений.
- **Правка `web/dfn-patch.js`.** Увеличьте `TAG` (сейчас `dfn-patch-1`,
  следующий — `dfn-patch-2`). Имя бандла не меняется, поэтому без нового тега
  клиенты со старым service worker могут не увидеть изменение.
- **Замена файлов в `web/dfn/`.** `TAG` поднимать не обязательно: Caddy отдаёт
  `/dfn/*` с `no-cache`, и браузер перепроверит файлы при следующем включении
  режима. Достаточно заменить файлы и перезапустить контейнер.
- **Обновление плагина.** Замените файлы в `web/dfn/` файлами из `dist/` новой
  версии `@cc-livekit/audio-pipeline-plugin`, обновите таблицу в
  `web/dfn/README.md`, проверьте, что имена `AudioPipelineWorklet.js`,
  `AudioPipelineWorker.js`, `deepfilter.wasm`, `rnnoise.wasm` не изменились
  (если изменились — поправьте URL в `dfn-patch.js`).
- **Откат.** Уберите `node /opt/dfn-patch.js` из `web.command` (или верните
  предыдущую версию файлов) и перезапустите `web`:
  `docker compose up -d --force-recreate web`. Настройка `deepfilter` в
  `localStorage` после отката станет невалидной и сбросится на значение по
  умолчанию (`enhanced`).

## Ограничения

- DeepFilterNet3 тяжелее RNNoise: первый запуск грузит ~18 МБ и компилирует
  WASM, дальше обработка идёт на CPU клиента. На слабом ноутбуке это заметнее,
  чем `enhanced`; сервер не нагружается.
- Нужен браузер с `AudioWorklet`, `Worker` и WebAssembly — это все актуальные
  Chrome/Edge/Firefox/Safari и Electron-клиент AviaClient.
- Режим относится только к микрофону. Звук демонстрации экрана и звуки
  саундборда идут другими путями и не обрабатываются.
- После ошибки инициализации режим не повторяет попытку до перезагрузки
  страницы (см. выше).

## Лицензии

`@cc-livekit/audio-pipeline-plugin` распространяется по Apache-2.0
(`web/dfn/LICENSE`). Модель и `libDF` — из проекта
[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet), dual license
MIT / Apache-2.0. Файлы не модифицировались; атрибуция лежит рядом с ними в
`web/dfn/README.md`.
