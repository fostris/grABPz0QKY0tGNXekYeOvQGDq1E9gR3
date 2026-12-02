// Adds DeepFilterNet3 as a fourth microphone noise-suppression mode and wires
// the voice changer that the bundled audio-pipeline plugin already ships.
//
// The upstream web build already ships a voice processor with three modes:
// `disabled`, `browser` (native WebRTC constraints) and `enhanced` (an RNNoise
// AudioWorklet fetched from cdn.jsdelivr.net). This pass adds `deepfilter`,
// backed by DeepFilterNet3 running in WASM inside a LiveKit TrackProcessor.
// The WASM/worklet files are copied next to the bundle (see web/dfn/) and are
// served from our own domain, so the mode does not depend on jsDelivr.
//
// The same `@cc-livekit/audio-pipeline-plugin` build contains a SoundTouch
// pitch shifter (`soundtouch.wasm`, 32 KB). It is exposed as
// `window.__stoatVoiceChanger` for the panel in web/voice-changer-patch.js:
// the panel stores `{enabled, pitchSemiTones}` in localStorage, this wrapper
// feeds it to the pipeline, and pitch changes are applied live through
// setModuleConfig("soundtouch", ...) without rebuilding the track.
//
// What the pass does, in order:
//   1. copies web/dfn/* into dist_injected/dfn/ so sirv serves /dfn/...;
//   2. prepends a small IIFE that defines window.__stoatDfnWrap(settings, CEe)
//      (a TrackProcessor that delegates to the upstream CEe processor for the
//      other modes and to DeepFilterNet3 for `deepfilter`);
//   3. teaches the settings validator about `deepfilter` and adds the option
//      to the "Noise suppression" select;
//   4. swaps `new CEe(...)` for that wrapper when the mic track is published;
//   5. bumps the entry URL / service-worker revisions, because the bundle
//      keeps its build-time filename and cached copies must be re-fetched.
//
// Runs on every container start, last (see web.command in compose.yml), after
// i18n-patch.js. If a minified anchor disappears after an image update the
// pass logs a WARNING instead of leaving a half-broken bundle.

const fs = require("fs");
const path = require("path");

const DIR = process.env.DFN_WEB_DIR || "/app/dist_injected";
const SRC = process.env.DFN_SRC_DIR || "/opt/dfn";
const TAG = "dfn-patch-2";
const MARK = "__stoatDfnPatch";

const SNIPPET = String.raw`(() => {
	if (window.__stoatDfnPatch) return;
	window.__stoatDfnPatch = true;

	var BASE = "/dfn/";
	var state = { module: null, failed: false };

	// Shared with web/voice-changer-patch.js. That pass only draws the panel;
	// all audio decisions stay here, next to the processor that owns them.
	var VOICE_KEY = "stoatVoiceChanger";
	var PRESETS = { original: 0, goddess: 4, loli: 12, uncle: -4, monster: -10 };
	var voice = { enabled: false, pitchSemiTones: 0 };
	var voiceRef = { dfn: null, settings: null, pending: false };
	var voiceTimer = null;

	function clampPitch(value) {
		var n = Number(value);
		if (!Number.isFinite(n)) n = 0;
		return Math.max(-12, Math.min(12, Math.round(n)));
	}

	function normalizeVoice(raw) {
		var pitch = raw && raw.pitchSemiTones != null
			? raw.pitchSemiTones
			: raw && raw.preset != null && PRESETS[raw.preset] != null
				? PRESETS[raw.preset]
				: voice.pitchSemiTones;
		return { enabled: Boolean(raw && raw.enabled), pitchSemiTones: clampPitch(pitch) };
	}

	function readVoice() {
		try {
			var raw = JSON.parse(localStorage.getItem(VOICE_KEY) || "null");
			if (raw && typeof raw === "object") voice = normalizeVoice(raw);
		} catch (e) {}
		return voice;
	}

	function saveVoice() {
		try { localStorage.setItem(VOICE_KEY, JSON.stringify(voice)); } catch (e) {}
	}

	function voiceConfig() {
		return { enabled: voice.enabled, pitchSemiTones: voice.pitchSemiTones };
	}

	function loadModule() {
		if (!state.module) {
			state.module = import(BASE + "audio-pipeline.js").catch((e) => {
				state.module = null;
				throw e;
			});
		}
		return state.module;
	}

	function wanted(settings) {
		return String(settings && settings.noiseSupression) === "deepfilter" && !state.failed;
	}

	// The pipeline must also run when the voice changer is on: SoundTouch lives
	// inside it, so the CEe fallback would silently drop the effect.
	function pipelineWanted(settings) {
		return wanted(settings) || (voice.enabled && !state.failed);
	}

	function denoiseStage(settings) {
		return String(settings && settings.noiseSupression) === "deepfilter"
			? "deepfilternet"
			: "rnnoise";
	}

	// "browser" and "disabled" mean "no neural denoise"; the pipeline still
	// runs for the voice changer, with its denoise stage switched off.
	function denoiseOff(settings) {
		var mode = String(settings && settings.noiseSupression);
		return mode === "disabled" || mode === "browser";
	}

	// LiveKit adopts processor.processedTrack only when the local track is
	// restarted. The panel calls this when the toggle changes which processor
	// must run; pitch changes alone are applied live.
	function restartMic() {
		var room = window.__stoatRoom;
		if (!room || String(room.state || "") !== "connected") return false;
		var participant = room.localParticipant;
		if (!participant) return false;
		var publication = null;
		try {
			if (typeof participant.getTrackPublication === "function") {
				publication = participant.getTrackPublication("microphone");
			}
		} catch (e) {}
		if (!publication && participant.trackPublications) {
			participant.trackPublications.forEach(function (item) {
				if (publication) return;
				if (String(item && item.source) === "microphone") publication = item;
			});
		}
		var track = publication && (publication.audioTrack || publication.track);
		if (!track || typeof track.restartTrack !== "function") return false;
		try {
			track.restartTrack();
			voiceRef.pending = true;
			// Do not leave the panel on "restarting" forever if the track
			// restart is skipped (for example while the mic is muted).
			var pendingTimer = setTimeout(function () { voiceRef.pending = false; }, 4000);
			if (pendingTimer && typeof pendingTimer.unref === "function") pendingTimer.unref();
			return true;
		} catch (e) {
			return false;
		}
	}

	function pushVoice() {
		var dfn = voiceRef.dfn;
		if (!dfn || typeof dfn.setModuleConfig !== "function") return;
		try {
			var result = dfn.setModuleConfig("soundtouch", voiceConfig());
			if (result && typeof result.catch === "function") result.catch(function () {});
		} catch (e) {}
	}

	function schedulePush() {
		if (voiceTimer) clearTimeout(voiceTimer);
		voiceTimer = setTimeout(function () {
			voiceTimer = null;
			pushVoice();
		}, 80);
	}

	window.__stoatVoiceChanger = {
		get: function () {
			return { enabled: voice.enabled, pitchSemiTones: voice.pitchSemiTones };
		},
		set: function (patch) {
			var wasEnabled = voice.enabled;
			voice = normalizeVoice(Object.assign({}, voice, patch || {}));
			saveVoice();
			if (!voiceRef.dfn) {
				// Outside the pipeline only a toggle changes which processor
				// must run; a pitch change is picked up when it is built.
				if (voice.enabled !== wasEnabled) restartMic();
				return window.__stoatVoiceChanger.get();
			}
			if (!voice.enabled && !wanted(voiceRef.settings || {})) {
				restartMic();
				return window.__stoatVoiceChanger.get();
			}
			schedulePush();
			return window.__stoatVoiceChanger.get();
		},
		status: function () {
			return {
				available: !state.failed,
				pipeline: Boolean(voiceRef.dfn),
				active: Boolean(voiceRef.dfn && voice.enabled),
				pending: voiceRef.pending,
			};
		},
		restartMic: restartMic,
		_attach: function (dfn, settings) {
			voiceRef.dfn = dfn;
			voiceRef.settings = settings;
			voiceRef.pending = false;
			if (voice.enabled) pushVoice();
		},
		_detach: function (dfn) {
			if (!dfn || voiceRef.dfn === dfn) {
				voiceRef.dfn = null;
				voiceRef.pending = false;
			}
		},
	};

	readVoice();

	class StoatDfnProcessor {
		constructor(settings, CEe) {
			this.name = "stoat-voice-processor";
			this.settings = settings;
			this.CEe = CEe;
			this.processedTrack = undefined;
			this._ce = null;
			this._dfn = null;
			this._ctx = null;
			this._mode = null;
			this._gain = null;
			this._stage = null;
			this._denoiseOff = null;

			// No settings watcher is needed here. The client restarts the
			// microphone track whenever noiseSupression changes (its settings
			// effect calls restartTrack()), and LiveKit then calls restart()
			// below and adopts the new processedTrack for the sender. A switch
			// therefore crosses this class's restart, which tears down one
			// pipeline and builds the other. The voice changer toggle does the
			// same through window.__stoatVoiceChanger.restartMic().
		}

		_teardownGain() {
			if (!this._gain) return;
			clearInterval(this._gain.timer);
			try { this._gain.source.disconnect(); } catch (e) {}
			try { this._gain.gain.disconnect(); } catch (e) {}
			try { this._gain.dest.disconnect(); } catch (e) {}
			try {
				this._gain.dest.stream.getTracks().forEach(function (t) { t.stop(); });
			} catch (e) {}
			this._gain = null;
		}

		// The upstream processor applies inputVolume itself; the DeepFilterNet
		// TrackProcessor has no gain stage, so feed it through a GainNode and
		// keep that node in sync with the settings slider.
		_buildGain(ctx, track) {
			if (!ctx) throw new Error("no AudioContext for the audio pipeline");
			if (!track) throw new Error("no microphone track for the audio pipeline");
			var source = ctx.createMediaStreamSource(new MediaStream([track]));
			var gain = ctx.createGain();
			var value = Number(this.settings.inputVolume);
			gain.gain.value = Number.isFinite(value) ? value : 1;
			var dest = ctx.createMediaStreamDestination();
			source.connect(gain);
			gain.connect(dest);
			var self = this;
			var timer = setInterval(function () {
				var v = Number(self.settings.inputVolume);
				if (Number.isFinite(v) && gain.gain.value !== v) gain.gain.value = v;
			}, 250);
			this._gain = { source: source, gain: gain, dest: dest, timer: timer };
			return dest.stream.getAudioTracks()[0];
		}

		async _stop() {
			this._teardownGain();
			if (this._dfn) {
				if (window.__stoatVoiceChanger) window.__stoatVoiceChanger._detach(this._dfn);
				try { await this._dfn.destroy(); } catch (e) {}
				this._dfn = null;
			}
			if (this._ce) {
				try { await this._ce.destroy(); } catch (e) {}
				this._ce = null;
			}
			this._mode = null;
			this._stage = null;
			this._denoiseOff = null;
			this.processedTrack = undefined;
			this._ctx = null;
		}

		async _startCe(opts) {
			var ce = new this.CEe(this.settings);
			try {
				await ce.init(opts);
			} catch (e) {
				try { await ce.destroy(); } catch (e2) {}
				throw e;
			}
			this._ce = ce;
			this._mode = "ce";
			this.processedTrack = ce.processedTrack;
		}

		// Last resort: no RNNoise and no DeepFilterNet, just the inputVolume
		// gain. CEe.init() loads its RNNoise worklet from jsDelivr even when
		// the selected mode does not use it, so it can fail for the same CDN
		// reason this patch exists; the microphone must keep working.
		async _startPass(opts) {
			var ctx = opts.audioContext || this._ctx;
			if (!ctx || !opts.track) throw new Error("no track for the plain voice processor");
			this._ctx = ctx;
			this.processedTrack = this._buildGain(ctx, opts.track);
			this._mode = "pass";
		}

		async _startDfn(opts) {
			var ctx = opts.audioContext || this._ctx;
			if (!ctx) throw new Error("no AudioContext for the audio pipeline");
			this._ctx = ctx;

			var stage = denoiseStage(this.settings);
			var denoiseOff = denoiseOff(this.settings);
			var soundTouch = voiceConfig();

			var mod = await loadModule();
			var ProcClass = mod && mod.AudioPipelineTrackProcessor;
			if (!ProcClass) throw new Error("AudioPipelineTrackProcessor is missing");

			var gained = this._buildGain(ctx, opts.track);
			var dfn = new ProcClass({
				workletUrl: BASE + "AudioPipelineWorklet.js",
				workerUrl: BASE + "AudioPipelineWorker.js",
				stages: { denoise: stage },
				moduleConfigs: {
					deepfilternet: { attenLimDb: 100, postFilterBeta: 0 },
					soundtouch: soundTouch,
				},
			});
			try {
				await dfn.init({
					track: gained,
					kind: opts.kind,
					element: opts.element,
					localTrack: opts.localTrack,
					audioContext: ctx,
				});
				if (denoiseOff) await dfn.setDenoiseEnabled(false);
			} catch (e) {
				this._teardownGain();
				try { await dfn.destroy(); } catch (e2) {}
				throw e;
			}
			this._dfn = dfn;
			this._mode = "dfn";
			this._stage = stage;
			this._denoiseOff = denoiseOff;
			this.processedTrack = dfn.processedTrack;
			if (window.__stoatVoiceChanger) {
				window.__stoatVoiceChanger._attach(dfn, this.settings);
			}
		}

		async init(opts) {
			await this._stop();
			if (opts.audioContext) this._ctx = opts.audioContext;
			if (pipelineWanted(this.settings)) {
				try {
					await this._startDfn(opts);
					return;
				} catch (e) {
					state.failed = true;
					console.warn(
						"[dfn] audio pipeline could not start; the built-in processor is used instead:",
						e,
					);
				}
			}
			try {
				await this._startCe(opts);
			} catch (e) {
				console.warn(
					"[dfn] built-in voice processor failed; using a plain gain track:",
					e,
				);
				await this._startPass(opts);
			}
		}

		async restart(opts) {
			if (opts.audioContext) this._ctx = opts.audioContext;
			// Stay on the plain gain track when the built-in processor already
			// failed: retrying it would re-fetch RNNoise from the same CDN on
			// every echo-cancellation/AGC change and stall the mic restart.
			var target = pipelineWanted(this.settings)
				? "dfn"
				: this._mode === "pass"
					? "pass"
					: "ce";

			if (target === "dfn") {
				var stage = denoiseStage(this.settings);
				var denoiseOff = denoiseOff(this.settings);
				// A change of the denoise stage or of the "browser/disabled"
				// switch cannot be applied to a running pipeline; rebuild it.
				if (
					this._mode !== "dfn" ||
					!this._dfn ||
					this._stage !== stage ||
					this._denoiseOff !== denoiseOff
				) {
					await this.init(opts);
					return;
				}
				this._teardownGain();
				var track = this._buildGain(this._ctx, opts.track);
				try {
					await this._dfn.restart({
						track: track,
						kind: opts.kind,
						element: opts.element,
						localTrack: opts.localTrack,
						audioContext: this._ctx,
					});
					this.processedTrack = this._dfn.processedTrack;
					if (window.__stoatVoiceChanger) {
						window.__stoatVoiceChanger._attach(this._dfn, this.settings);
					}
				} catch (e) {
					console.warn("[dfn] audio pipeline restart failed; rebuilding the processor:", e);
					await this.init(opts);
				}
				return;
			}

			if (target === "pass" && this._mode === "pass") {
				this._teardownGain();
				this.processedTrack = this._buildGain(this._ctx, opts.track);
				return;
			}

			if (target === "ce" && this._mode === "ce" && this._ce) {
				try {
					await this._ce.restart(opts);
					this.processedTrack = this._ce.processedTrack;
					return;
				} catch (e) {
					console.warn(
						"[dfn] built-in voice processor restart failed; using a plain gain track:",
						e,
					);
					await this._stop();
					await this._startPass(opts);
					return;
				}
			}

			await this.init(opts);
		}

		async destroy() {
			await this._stop();
		}

		onPublish(room) {
			var active = this._mode === "dfn" ? this._dfn : this._ce;
			if (active && active.onPublish) return active.onPublish(room);
		}

		onUnpublish() {
			var active = this._mode === "dfn" ? this._dfn : this._ce;
			if (active && active.onUnpublish) return active.onUnpublish();
		}
	}

	window.__stoatDfnWrap = function (settings, CEe) {
		return new StoatDfnProcessor(settings, CEe);
	};
})();`;

// 1. Publish the WASM/worklet assets under /dfn/.
if (!fs.existsSync(SRC)) {
	console.log(`dfn patch: WARNING ${SRC} not found, DeepFilterNet3 not enabled`);
	process.exit(0);
}
const destDir = path.join(DIR, "dfn");
fs.rmSync(destDir, { recursive: true, force: true });
fs.cpSync(SRC, destDir, { recursive: true });
console.log(`dfn patch: assets copied to ${destDir}`);
if (!fs.existsSync(path.join(destDir, "soundtouch.wasm"))) {
	console.log("dfn patch: WARNING soundtouch.wasm is missing, the voice changer will not start");
}

// 2. Patch the entry bundle.
const assetsDir = path.join(DIR, "assets");
if (!fs.existsSync(assetsDir)) {
	console.log(`dfn patch: WARNING ${assetsDir} not found, nothing to do`);
	process.exit(0);
}

const bundles = fs
	.readdirSync(assetsDir)
	.filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

const PROC_ANCHOR = "this.voiceProcessor=new CEe(this.#e)";
const PROC_PATCHED = "this.voiceProcessor=window.__stoatDfnWrap(this.#e,CEe)";
const LIST_ANCHOR = 'const iOe=["disabled","browser","enhanced"]';
const LIST_PATCHED = 'const iOe=["disabled","browser","enhanced","deepfilter"]';
const OPTIONS_ANCHOR =
	'enhanced:{title:l(b,{id:"4yv9An"}),description:l(b,{id:"leFZxB"}),shortDesc:l(b,{id:"-IScY0"})}';
const OPTIONS_PATCHED =
	OPTIONS_ANCHOR +
	',deepfilter:{title:"DeepFilterNet3",shortDesc:"DeepFilterNet3",description:"DeepFilterNet3 (WASM)"}';

// The entry is normally index-<hash>.js; fall back to any bundle if an image
// update ever renames it.
function findEntry() {
	for (const name of bundles) {
		const src = fs.readFileSync(path.join(assetsDir, name), "utf8");
		if (src.includes(PROC_ANCHOR) || src.includes(PROC_PATCHED)) return { name, src };
	}
	for (const name of fs.readdirSync(assetsDir)) {
		if (!name.endsWith(".js") || name.endsWith(".map")) continue;
		const src = fs.readFileSync(path.join(assetsDir, name), "utf8");
		if (src.includes(PROC_ANCHOR) || src.includes(PROC_PATCHED)) return { name, src };
	}
	return null;
}

const found = findEntry();
if (!found) {
	console.log("dfn patch: WARNING voice processor anchor not found; DeepFilterNet3 not enabled");
	process.exit(0);
}

const entryName = found.name;
const entryBefore = found.src;
let entryAfter = entryBefore;
if (!entryAfter.includes(MARK)) entryAfter = SNIPPET + "\n" + entryAfter;

const applied = { setting: false, ui: false, processor: false };

if (entryAfter.includes(LIST_PATCHED)) {
	applied.setting = true;
} else if (entryAfter.includes(LIST_ANCHOR)) {
	entryAfter = entryAfter.replace(LIST_ANCHOR, LIST_PATCHED);
	applied.setting = true;
} else {
	console.log("dfn patch: WARNING settings validator anchor not found");
}

if (entryAfter.includes(OPTIONS_PATCHED)) {
	applied.ui = true;
} else if (entryAfter.includes(OPTIONS_ANCHOR)) {
	entryAfter = entryAfter.replace(OPTIONS_ANCHOR, OPTIONS_PATCHED);
	applied.ui = true;
} else {
	console.log("dfn patch: WARNING noise suppression select anchor not found");
}

if (entryAfter.includes(PROC_PATCHED)) {
	applied.processor = true;
} else if (entryAfter.includes(PROC_ANCHOR)) {
	entryAfter = entryAfter.replace(PROC_ANCHOR, PROC_PATCHED);
	applied.processor = true;
} else {
	console.log("dfn patch: WARNING processor construction anchor not found");
}

if (entryAfter === entryBefore) {
	console.log("dfn patch: bundle already patched, nothing to do");
	process.exit(0);
}
fs.writeFileSync(path.join(assetsDir, entryName), entryAfter);

// 3. Retag the entry so caches cannot hand out the previous bundle. Lazy
// chunks import the entry by name, and a different query string makes the
// browser evaluate a second copy of the whole app, so those imports have to
// move to the same URL as the page.
function tagged(revision) {
	const base = !revision || revision === "null" ? "" : revision;
	return base.split("+").includes(TAG) ? base : base ? `${base}+${TAG}` : TAG;
}

function escapeRe(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const htmlFile = path.join(DIR, "index.html");
const swFile = path.join(DIR, "serviceWorker.js");
let html = fs.readFileSync(htmlFile, "utf8");
let sw = fs.readFileSync(swFile, "utf8");
let bumped = 0;

let finalEntryTag = null;
const htmlRe = new RegExp(
	`((?:src|href)="[./]*assets/${escapeRe(entryName)})(?:\\?v=([^"]*))?(")`,
	"g",
);
html = html.replace(htmlRe, (_m, url, revision, close) => {
	finalEntryTag = tagged(revision);
	return `${url}?v=${finalEntryTag}${close}`;
});
if (!finalEntryTag) {
	console.log(`dfn patch: WARNING ${entryName} is not referenced from index.html`);
} else {
	fs.writeFileSync(htmlFile, html);
}

const swEntryRe = new RegExp(
	`"revision":(null|"[^"]*"),"url":"assets/${escapeRe(entryName)}(?:\\?[^"]*)?"`,
	"g",
);
sw = sw.replace(swEntryRe, (_m, revision) => {
	bumped += 1;
	const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
	finalEntryTag = finalEntryTag || value;
	return `"revision":"${value}","url":"assets/${entryName}?v=${value}"`;
});

if (finalEntryTag) {
	for (const name of fs.readdirSync(assetsDir)) {
		if (!name.endsWith(".js") || name === entryName) continue;
		const file = path.join(assetsDir, name);
		const src = fs.readFileSync(file, "utf8");
		const importRe = new RegExp(
			`(["']\\./${escapeRe(entryName)})(?:\\?v=[^"']*)?(["'])`,
			"g",
		);
		let next = src;
		let changed = 0;
		next = next.replace(importRe, (_m, prefix, quote) => {
			changed += 1;
			return `${prefix}?v=${finalEntryTag}${quote}`;
		});
		if (next === src) continue;
		fs.writeFileSync(file, next);

		const chunkRe = new RegExp(
			`"revision":(null|"[^"]*"),"url":"assets/${escapeRe(name)}(?:\\?[^"]*)?"`,
			"g",
		);
		sw = sw.replace(chunkRe, () => {
			bumped += 1;
			return `"revision":"${finalEntryTag}","url":"assets/${name}?v=${finalEntryTag}"`;
		});
		console.log(`dfn patch: retagged entry import in ${name} (${changed})`);
	}
}

sw = sw.replace(/"revision":(null|"[^"]*"),"url":"index\.html"/g, (_m, revision) => {
	bumped += 1;
	const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
	return `"revision":"${value}","url":"index.html"`;
});

if (bumped > 0) {
	fs.writeFileSync(swFile, sw);
} else {
	console.log("dfn patch: WARNING no matching service worker entries");
}

console.log(
	`dfn patch: ${entryName}; setting=${applied.setting ? "yes" : "no"}` +
		`; ui=${applied.ui ? "yes" : "no"}` +
		`; processor=${applied.processor ? "yes" : "no"}` +
		`; service worker revisions bumped: ${bumped}`,
);
