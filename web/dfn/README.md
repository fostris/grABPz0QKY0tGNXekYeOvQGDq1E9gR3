# DeepFilterNet3 assets for the web client

Vendored copies of the browser build used by `web/dfn-patch.js` to add a
`DeepFilterNet3` microphone noise-suppression mode and the SoundTouch voice
changer that the same plugin exposes.

| File | Purpose |
|---|---|
| `audio-pipeline.js` | `@cc-livekit/audio-pipeline-plugin` 1.1.17 (ESM) |
| `AudioPipelineWorklet.js` | AudioWorklet that feeds the DSP pipeline |
| `AudioPipelineWorker.js` | Worker that runs the WASM inference |
| `deepfilter.wasm` | DeepFilterNet3 model + bindings (16.6 MB) |
| `rnnoise.wasm` | RNNoise module; the plugin loads both during init |
| `soundtouch.wasm` | SoundTouch pitch shifter for the voice changer (32 KB) |

Source: <https://www.npmjs.com/package/@cc-livekit/audio-pipeline-plugin>
(`dist/` of version 1.1.17). The package is Apache-2.0; see `LICENSE`.

`soundtouch.wasm` powers the voice changer and must stay next to
`AudioPipelineWorklet.js`: the plugin resolves the module from the worklet URL
(`/dfn/soundtouch.wasm`), not from a separate option.

The DeepFilterNet3 weights and `libDF` are from the upstream
[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) project, dual
licensed MIT / Apache-2.0.

These files are served as `/dfn/...` from the patched web container. They are
not modified locally. Updating means replacing the files with a newer package
version; Caddy sends `Cache-Control: no-cache`, so browsers revalidate them on
the next call. Bump `TAG` in `web/dfn-patch.js` only when the patch itself
changes (the bundle keeps its build-time filename).
