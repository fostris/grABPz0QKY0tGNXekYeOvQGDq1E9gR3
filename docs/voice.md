# Голос: шумоподавление DeepFilterNet3 и voice changer

> Четвёртый режим подавления шума микрофона в настройках клиента, целиком на
> нашем домене: WASM-модель DeepFilterNet3 вместо RNNoise с чужого CDN.
> Плюс voice changer на SoundTouch в том же пайплайне: пресеты и слайдер питча.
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
каждом старте после `i18n-patch.js`; последним идёт `voice-changer-patch.js`,
чтобы URL entry-бандла собрал теги всех патчей (см. `web.command` в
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
   Обёртка же включает SoundTouch, если включён voice changer (см. ниже), и
   отдаёт панели API `window.__stoatVoiceChanger`.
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
| `web/dfn-patch.js` | патч бандла и обёртка процессора | ~21 КБ |
| `web/voice-changer-patch.js` | панель voice changer | ~15 КБ |
| `web/dfn/audio-pipeline.js` | `@cc-livekit/audio-pipeline-plugin` 1.1.17 (ESM) | ~57 КБ |
| `web/dfn/AudioPipelineWorklet.js` | AudioWorklet конвейера | ~10 КБ |
| `web/dfn/AudioPipelineWorker.js` | Worker с WASM-инференсом | ~43 КБ |
| `web/dfn/deepfilter.wasm` | модель DeepFilterNet3 | ~16,6 МБ |
| `web/dfn/rnnoise.wasm` | RNNoise, плагин грузит его при инициализации | ~1,6 МБ |
| `web/dfn/soundtouch.wasm` | SoundTouch для voice changer | ~32 КБ |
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

curl -sI https://mystoat53382472.duckdns.org/dfn/soundtouch.wasm
# 200, application/wasm, ~32 КБ

curl -s https://mystoat53382472.duckdns.org/ | grep -o 'assets/index-[^"]*\.js[^"]*'
# ...?v=soundboard-patch-17+i18n-patch-8+dfn-patch-2+invites-patch-1+voice-volume-patch-1+voice-changer-patch-2

curl -s https://mystoat53382472.duckdns.org/serviceWorker.js | grep -c 'dfn-patch-2'
curl -s https://mystoat53382472.duckdns.org/serviceWorker.js | grep -c 'voice-changer-patch-2'
```

В браузере/десктоп-клиенте:

```js
window.__stoatDfnPatch === true
// в списке «Подавление шума» четыре пункта, последний — DeepFilterNet3
window.__stoatVoiceChanger.get()
// { enabled: false, pitchSemiTones: 0 } до первого включения
```

Во вкладке Network при первом включении режима должны появиться
`/dfn/audio-pipeline.js`, `/dfn/AudioPipelineWorklet.js`,
`/dfn/AudioPipelineWorker.js`, `/dfn/rnnoise.wasm` и `/dfn/deepfilter.wasm`.
При первом включении voice changer — ещё `/dfn/soundtouch.wasm`.
В консоли не должно быть `[dfn] ... could not start`.

В логах контейнера:

```bash
docker compose logs --tail=20 web | grep 'dfn patch'
# dfn patch: assets copied to /app/dist_injected/dfn
# dfn patch: index-XXXXXXXX.js; setting=yes; ui=yes; processor=yes; service worker revisions bumped: 2
# voice changer patch: index-XXXXXXXX.js; settings=yes; ui=yes; service worker revisions bumped: 2
```

Локально, без Docker:

```bash
node --test web/test/voice-changer.test.js
```

Тест проверяет API `window.__stoatVoiceChanger`, клэмп питча, живое применение,
перезапуск микрофона и идемпотентность обоих патчей (маркеры и теги).

## Обслуживание

- **Обновление образа `web`.** Ничего делать не нужно: `inject.js` заново
  создаёт `dist_injected`, патч применяется к свежему бандлу. Если minified
  якорь исчезнет, в логе будет `dfn patch: WARNING ...`, а клиент продолжит
  работать без нового режима — проверяйте строку `dfn patch:` после обновлений.
- **Правка `web/dfn-patch.js`.** Увеличьте `TAG` (сейчас `dfn-patch-2`,
  следующий — `dfn-patch-3`). Имя бандла не меняется, поэтому без нового тега
  клиенты со старым service worker могут не увидеть изменение.
- **Правка `web/voice-changer-patch.js`.** Поднимите `TAG` (сейчас
  `voice-changer-patch-2`), иначе панель останется в кэше service worker.
- **Замена файлов в `web/dfn/`.** `TAG` поднимать не обязательно: Caddy отдаёт
  `/dfn/*` с `no-cache`, и браузер перепроверит файлы при следующем включении
  режима. Достаточно заменить файлы и перезапустить контейнер.
- **Обновление плагина.** Замените файлы в `web/dfn/` файлами из `dist/` новой
  версии `@cc-livekit/audio-pipeline-plugin`, обновите таблицу в
  `web/dfn/README.md`, проверьте, что имена `AudioPipelineWorklet.js`,
  `AudioPipelineWorker.js`, `deepfilter.wasm`, `rnnoise.wasm` не изменились
  (если изменились — поправьте URL в `dfn-patch.js`).
- **Откат.** Уберите `node /opt/dfn-patch.js` и
  `node /opt/voice-changer-patch.js` из `web.command` (или верните предыдущую
  версию файлов) и перезапустите `web`:
  `docker compose up -d --force-recreate web`. Настройка `deepfilter` в
  `localStorage` после отката станет невалидной и сбросится на значение по
  умолчанию (`enhanced`); ключ `stoatVoiceChanger` останется, но им никто не
  будет пользоваться.

## Voice changer

Панель 🎭 рядом с кнопкой громкости участников меняет высоту исходящего
микрофона: пять пресетов и слайдер −12…+12 полутонов.

| Пресет | Сдвиг |
|---|---|
| Оригинал | 0, эффект выключен |
| Выше | +4 |
| Высокий | +12 |
| Ниже | −4 |
| Низкий | −10 |

Выбор хранится в `localStorage.stoatVoiceChanger` (`{enabled, pitchSemiTones}`)
и переживает перезапуск клиента. Эффект слышат другие участники; себя можно
услышать только в тестовом звонке с второго аккаунта. Работает и в браузере, и
в AviaClient: клиент грузит тот же бандл с нашего домена.

Кнопка показывается только в авторизованной сессии. Убрать её можно в
**Настройки → Голос и видео → «Показывать кнопку voice changer»**; значение
хранится в настройках клиента, как остальные параметры голоса.

### Как устроено

- `web/dfn-patch.js` при создании процессора передаёт
  `moduleConfigs.soundtouch = {enabled, pitchSemiTones}` и публикует
  `window.__stoatVoiceChanger` (`get` / `set` / `status` / `restartMic`).
- `web/dfn/soundtouch.wasm` лежит рядом с worklet, плагин скачивает его по
  `/dfn/soundtouch.wasm` при первом включении.
- Плагин инициализирует оба модуля шумоподавления сразу, поэтому первое
  включение voice changer вне режима DeepFilterNet3 тоже скачивает RNNoise и
  deepfilter.wasm (~18 МБ вместе). Дальше браузер держит их в кэше.
- Слайдер и пресеты применяются на ходу через
  `setModuleConfig("soundtouch", …)`, без перезапуска дорожки.
- Переключение «включён/выключен» может сменить процессор:
  - в режиме DeepFilterNet3 пайплайн уже работает — эффект просто
    включается и выключается;
  - в `enhanced`, `browser` и `disabled` пайплайн нужен только ради voice
    changer. Панель перезапускает локальный микрофон через
    `window.__stoatRoom.localParticipant` (`restartTrack()`), LiveKit вызывает
    `restart()` обёртки и подхватывает новый `processedTrack`;
  - в `browser` и `disabled` шумоподавление внутри пайплайна отключено, чтобы
    режим не менял поведение: остаются питч и `inputVolume`.
- Если пайплайн не запустился, панель пишет «Движок обработки не запустился»,
  а звонок продолжается на штатном процессоре без эффекта.
- Видимость кнопки: `state.auth.session` (запасной вариант — токен из
  `localStorage.auth`) и настройка `state.voice.voiceChangerButton`. Опрос раз
  в секунду, поэтому выход из аккаунта и переключатель применяются без
  перезагрузки.
- Патч добавляет `voiceChangerButton` в хранилище голосовых настроек
  (`default` / `clean` / getter / setter) и переключатель на странице «Голос и
  видео» рядом с echo cancellation и AGC.

Проверка в консоли клиента:

```js
window.__stoatVoiceChanger.status()
// { available: true, pipeline: true, active: true, pending: false } — в звонке с эффектом
```

В Network при первом включении появляется `/dfn/soundtouch.wasm` (~32 КБ).

## Громкость участников

В голосовом канале у каждого участника можно менять громкость **только у
себя**: остальные слышат его как обычно. Это не серверная настройка и не
действие над другим человеком — меняется локальное воспроизведение.

В клиенте есть два входа:

* правый клик по участнику в сетке звонка → **Volume** и **Mute** (штатное
  меню клиента);
* фиолетовая кнопка **🎚** рядом с саундбордом и инвайтами — панель со списком
  людей в текущем канале, ползунком `0–300%`, кнопкой mute и сбросом на 100%.

Звук демонстрации экрана регулируется отдельно: в контекстном меню участника
это **Screen Share Volume**. Панель 🎚 меняет микрофон.

Обе панели используют один и тот же локальный store `state.voice`
(`userVolumes` и `userMutes`). `RoomAudioManager` применяет его к каждому
`RemoteAudioTrack`, поэтому изменение слышит только тот, кто двигает
ползунок. Настройки сохраняются в локальном профиле клиента и переживают
перезапуск; у других участников они свои.

Патч `web/voice-volume-patch.js`:

1. добавляет панель;
2. выставляет `window.__stoatState`, чтобы панель и контекстное меню работали
   с одним состоянием;
3. исправляет баг `getUserVolume()`: раньше `0 || 1` превращал 0% в 100%,
   теперь ноль — это настоящая тишина. То же для громкости демонстрации
   экрана;
4. оставляет резервный путь через `track.setVolume()` / `<audio>.volume`, если
   якорь состояния в новом бандле не найдётся (в логе будет
   `voice volume patch: WARNING State constructor anchor not found`).

Проверка после деплоя:

```bash
docker compose logs --tail=20 web | grep 'voice volume patch'
curl -s https://mystoat53382472.duckdns.org/ | grep -o 'voice-volume-patch-1'
```

В консоли клиента: `window.__stoatVoiceVolumePatch === true`. В голосовом
канале с другим человеком нажмите **🎚**: у него должен быть отдельный
ползунок. Поставьте 0% — он замолчит только у вас; у остальных звук не
изменится. При правке патча поднимите `TAG` (сейчас
`voice-volume-patch-1`).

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
- Voice changer — это сдвиг высоты (SoundTouch), а не подмена тембра: пресеты
  «низкий» и «высокий» меняют питч, но не форманты. «Голос конкретного человека»
  (RVC и подобные модели) требует GPU и отдельного сервиса; в браузерный патч
  он не входит.
- На крайних значениях ±12 слышны артефакты, а сам SoundTouch добавляет
  небольшую задержку к микрофону. На слабом ноутбуке включённый эффект заметнее
  по CPU, чем один DeepFilterNet3.
- Если пайплайн уже упал в этой сессии, voice changer не запустится до
  перезагрузки страницы — панель показывает это в статусе.

## Лицензии

`@cc-livekit/audio-pipeline-plugin` распространяется по Apache-2.0
(`web/dfn/LICENSE`). Модель и `libDF` — из проекта
[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet), dual license
MIT / Apache-2.0. Файлы не модифицировались; атрибуция лежит рядом с ними в
`web/dfn/README.md`.
