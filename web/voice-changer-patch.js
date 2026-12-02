// In-client voice changer panel.
//
// The audio side lives in web/dfn-patch.js: the bundled
// @cc-livekit/audio-pipeline-plugin already contains a SoundTouch pitch
// shifter, and that pass exposes it as window.__stoatVoiceChanger. This pass
// only draws the panel and calls the API:
//
//   get()                      -> { enabled, pitchSemiTones }
//   set(patch)                 -> persists and applies
//   status()                   -> { available, pipeline, active }
//   restartMic()               -> restarts the local microphone track
//
// Presets map to semitones (original 0, goddess +4, loli +12, uncle -4,
// monster -10). The slider allows anything in -12..12. Choosing a preset
// enables the effect; "Оригинал" switches it off.
//
// Like the other bundle passes this prepends a self-contained IIFE to the
// entry bundle on every web container start and bumps the entry revisions, so
// an installed service worker cannot keep serving the previous copy.

const fs = require("fs");
const path = require("path");

const DIR = process.env.VOICE_CHANGER_WEB_DIR || "/app/dist_injected";
const TAG = "voice-changer-patch-2";
const MARK = "__stoatVoiceChangerPatch";

const SNIPPET = String.raw`(() => {
	if (window.__stoatVoiceChangerPatch) return;
	window.__stoatVoiceChangerPatch = true;

	var PRESETS = [
		{ id: 'original', label: 'Оригинал', pitch: 0 },
		{ id: 'goddess', label: 'Выше +4', pitch: 4 },
		{ id: 'loli', label: 'Высокий +12', pitch: 12 },
		{ id: 'uncle', label: 'Ниже -4', pitch: -4 },
		{ id: 'monster', label: 'Низкий -10', pitch: -10 },
	];

	function api() {
		return window.__stoatVoiceChanger || null;
	}

	function inCall() {
		var room = window.__stoatRoom;
		return Boolean(room && String(room.state || '') === 'connected');
	}

	function formatPitch(value) {
		var n = Number(value) || 0;
		return (n > 0 ? '+' : '') + n + ' пт';
	}

	var STYLE = [
		':host{all:initial}',
		'*{box-sizing:border-box}',
		'.wrap{position:fixed;right:174px;bottom:76px;z-index:2147483003;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:13px;color:#eee;display:flex;flex-direction:column;align-items:flex-end;gap:8px}',
		'.fab{position:relative;width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;font-size:20px;line-height:1;color:#fff;background:linear-gradient(145deg,#b45309,#f59e0b);box-shadow:0 6px 18px rgba(0,0,0,.45);transition:transform .12s ease,filter .12s ease}',
		'.fab:hover{transform:translateY(-1px);filter:brightness(1.08)}',
		'.fab:active{transform:translateY(0)}',
		'.fab.on::after{content:"";position:absolute;right:2px;top:2px;width:10px;height:10px;border-radius:50%;background:#7cf0a8;border:2px solid #1b1b20}',
		'.panel{width:min(330px,calc(100vw - 24px));max-height:74vh;overflow:auto;border-radius:12px;background:rgba(24,24,29,.97);border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 48px rgba(0,0,0,.55);padding:12px}',
		'.panel[hidden]{display:none}',
		'.head{display:flex;align-items:center;gap:6px;margin-bottom:9px}',
		'.title{font-weight:600;font-size:13px;letter-spacing:.2px}',
		'.ver{font-size:9px;opacity:.38;letter-spacing:.4px}',
		'.spacer{flex:1}',
		'.icon{width:24px;height:24px;border-radius:6px;border:0;background:rgba(255,255,255,.07);color:#ddd;cursor:pointer;font-size:13px;line-height:1}',
		'.icon:hover{background:rgba(255,255,255,.15)}',
		'.toggle{display:flex;align-items:center;gap:8px;width:100%;padding:9px 11px;margin-bottom:10px;border-radius:9px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.045);color:#eee;cursor:pointer;font:inherit;text-align:left}',
		'.toggle:hover{background:rgba(255,255,255,.08)}',
		'.toggle .dot{width:8px;height:8px;border-radius:50%;background:#6b6b76;flex:none}',
		'.toggle.on{border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.12)}',
		'.toggle.on .dot{background:#f5b34b;box-shadow:0 0 8px rgba(245,158,11,.8)}',
		'.toggle-text{font-size:12px;font-weight:600}',
		'.presets{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-bottom:10px}',
		'.preset{min-width:0;padding:7px 2px;border-radius:8px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.045);color:#ddd;cursor:pointer;font:inherit;font-size:10px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
		'.preset:hover{background:rgba(255,255,255,.1)}',
		'.preset.active{border-color:#f5b34b;background:rgba(245,158,11,.16);color:#ffe1b3}',
		'.slider-row{display:flex;align-items:center;gap:8px;margin-bottom:9px}',
		'.slider-label{flex:none;font-size:10px;opacity:.65}',
		'.slider{flex:1;min-width:0;height:20px;margin:0;padding:0;border:0;background:transparent;accent-color:#f5b34b;cursor:pointer}',
		'.out{flex:none;min-width:46px;text-align:right;font-size:10px;font-variant-numeric:tabular-nums;opacity:.85}',
		'.reset{flex:none;width:22px;height:22px;border-radius:6px;border:0;cursor:pointer;font-size:11px;line-height:1;color:#ccc;background:rgba(255,255,255,.06)}',
		'.reset:hover{background:rgba(255,255,255,.15)}',
		'.note{margin:0 0 8px;font-size:10px;line-height:1.4;opacity:.6}',
		'.status{min-height:15px;font-size:10px;opacity:.7;line-height:1.3}',
		'.status.err{color:#ff9c9c;opacity:1}',
	].join('');

	var host = document.createElement('div');
	host.id = 'stoat-voice-changer';
	// Stays hidden until the settings and the session say it may be shown.
	host.style.display = 'none';
	var root = host.attachShadow({ mode: 'open' });
	root.innerHTML =
		'<style>' + STYLE + '</style>' +
		'<div class="wrap">' +
		'<div class="panel" hidden>' +
		'<div class="head"><span class="title">Voice changer</span><span class="ver">v1</span><span class="spacer"></span>' +
		'<button class="icon close" type="button" title="Закрыть">✕</button></div>' +
		'<button class="toggle" type="button"><span class="dot"></span><span class="toggle-text">Выключен</span></button>' +
		'<div class="presets"></div>' +
		'<div class="slider-row"><span class="slider-label">Питч</span>' +
		'<input class="slider" type="range" min="-12" max="12" step="1" value="0">' +
		'<span class="out">0 пт</span>' +
		'<button class="reset" type="button" title="Сбросить">⟲</button></div>' +
		'<div class="note">Сдвиг высоты голоса, не подмена тембра. Слышат другие; себя — только в тестовом звонке.</div>' +
		'<div class="status"></div>' +
		'</div>' +
		'<button class="fab" type="button" title="Voice changer">🎭</button>' +
		'</div>';

	var els = {
		fab: root.querySelector('.fab'),
		panel: root.querySelector('.panel'),
		close: root.querySelector('.close'),
		toggle: root.querySelector('.toggle'),
		toggleText: root.querySelector('.toggle-text'),
		presets: root.querySelector('.presets'),
		slider: root.querySelector('.slider'),
		out: root.querySelector('.out'),
		reset: root.querySelector('.reset'),
		status: root.querySelector('.status'),
	};

	var presetButtons = {};
	var statusTimer = null;
	var visibilityTimer = null;
	PRESETS.forEach(function (preset) {
		var button = document.createElement('button');
		button.type = 'button';
		button.className = 'preset';
		button.textContent = preset.label;
		button.title = preset.pitch === 0 ? 'Без сдвига' : formatPitch(preset.pitch);
		button.addEventListener('click', function () {
			apply(preset.pitch === 0
				? { enabled: false, pitchSemiTones: 0 }
				: { enabled: true, pitchSemiTones: preset.pitch });
		});
		presetButtons[preset.id] = button;
		els.presets.appendChild(button);
	});

	['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'paste'].forEach(function (type) {
		host.addEventListener(type, function (event) { event.stopPropagation(); }, false);
	});
	host.addEventListener('keydown', function (event) {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		if (!els.panel.hidden) close();
	}, false);

	function setStatus(text, kind) {
		els.status.textContent = text || '';
		els.status.className = 'status' + (kind ? ' ' + kind : '');
	}

	function read() {
		var a = api();
		if (!a) return { enabled: false, pitchSemiTones: 0 };
		try {
			return a.get();
		} catch (e) {
			return { enabled: false, pitchSemiTones: 0 };
		}
	}

	function apply(patch) {
		var a = api();
		if (!a) return;
		try {
			a.set(patch);
		} catch (e) {
			setStatus('Не удалось применить: ' + (e && e.message ? e.message : e), true);
		}
		refresh();
	}

	function refresh() {
		var cfg = read();
		var pitch = Number(cfg.pitchSemiTones) || 0;

		els.toggle.classList.toggle('on', Boolean(cfg.enabled));
		els.toggleText.textContent = cfg.enabled ? 'Включён' : 'Выключен';
		els.fab.classList.toggle('on', Boolean(cfg.enabled));
		els.slider.value = String(pitch);
		els.out.textContent = formatPitch(pitch);

		PRESETS.forEach(function (preset) {
			var button = presetButtons[preset.id];
			var matches = preset.pitch === pitch;
			button.classList.toggle('active', preset.id === 'original'
				? matches && !cfg.enabled
				: matches && Boolean(cfg.enabled));
		});

		refreshStatus(cfg);
	}

	function refreshStatus(cfg) {
		if (!cfg) cfg = read();
		var a = api();
		if (!a) {
			setStatus('Патч не загрузился', true);
			return;
		}
		var status = {};
		try {
			status = a.status ? a.status() : {};
		} catch (e) {}
		if (status && status.available === false) {
			setStatus('Движок обработки не запустился — обновите клиент', true);
			return;
		}
		if (!cfg.enabled) {
			setStatus(inCall() ? 'Выключен' : 'Вне звонка', false);
			return;
		}
		if (!inCall()) {
			setStatus('Включён — применится при входе в канал', false);
			return;
		}
		if (status && status.pending) {
			setStatus('Перезапуск микрофона…', false);
			return;
		}
		if (status && status.active) {
			setStatus('Применяется сейчас', false);
			return;
		}
		setStatus('Применится после переподключения к каналу', false);
	}

	function open() {
		els.panel.hidden = false;
		refresh();
		if (statusTimer) clearInterval(statusTimer);
		statusTimer = setInterval(function () {
			if (els.panel.hidden) {
				clearInterval(statusTimer);
				statusTimer = null;
				return;
			}
			refreshStatus();
		}, 1000);
	}

	function close() {
		els.panel.hidden = true;
		if (statusTimer) {
			clearInterval(statusTimer);
			statusTimer = null;
		}
	}

	els.fab.addEventListener('click', function () {
		if (els.panel.hidden) open();
		else close();
	});
	els.close.addEventListener('click', close);
	els.toggle.addEventListener('click', function () {
		apply({ enabled: !read().enabled });
	});
	var sliderTimer = null;
	els.slider.addEventListener('input', function () {
		var value = Number(els.slider.value) || 0;
		els.out.textContent = formatPitch(value);
		// localStorage is synchronous; do not write it for every pixel of drag.
		if (sliderTimer) return;
		sliderTimer = setTimeout(function () {
			sliderTimer = null;
			apply({ enabled: true, pitchSemiTones: Number(els.slider.value) || 0 });
		}, 60);
	});
	els.reset.addEventListener('click', function () {
		apply({ enabled: false, pitchSemiTones: 0 });
	});

	function getToken() {
		try {
			var raw = localStorage.getItem('auth');
			if (!raw) return '';
			var parsed = JSON.parse(raw);
			return (parsed && parsed.session && parsed.session.token) || (parsed && parsed.token) || '';
		} catch (e) {
			return '';
		}
	}

	// The app State exposes the live auth and voice stores. A stale token in
	// localStorage is not enough: the login screen can be shown while it is
	// still there, so prefer the session from the State.
	function authorized() {
		var appState = window.__stoatState;
		if (appState && appState.auth) return Boolean(appState.auth.session);
		return Boolean(getToken());
	}

	function settingEnabled() {
		var appState = window.__stoatState;
		var voice = appState && appState.voice;
		if (!voice) return true;
		try {
			return voice.voiceChangerButton !== false;
		} catch (e) {
			return true;
		}
	}

	function syncVisibility() {
		var visible = authorized() && settingEnabled();
		host.style.display = visible ? '' : 'none';
		if (!visible) close();
		return visible;
	}

	function mount() {
		if (!document.body) {
			setTimeout(mount, 200);
			return;
		}
		if (!document.getElementById('stoat-voice-changer')) document.body.appendChild(host);
		syncVisibility();
		refresh();
		if (!visibilityTimer) visibilityTimer = setInterval(syncVisibility, 1000);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', mount);
	} else {
		// This snippet is prepended before the dfn wrapper in the same bundle;
		// a macrotask makes sure window.__stoatVoiceChanger exists by mount time.
		setTimeout(mount, 0);
	}
})();`;

// The panel only works next to the wrapper from dfn-patch.js, so patch the
// entry bundle that contains it and nothing else.
const assetsDir = path.join(DIR, "assets");
if (!fs.existsSync(assetsDir)) {
	console.log(`voice changer patch: WARNING ${assetsDir} not found, nothing to do`);
	process.exit(0);
}

let entry = null;
const candidates = fs
	.readdirSync(assetsDir)
	.filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

for (const name of candidates) {
	const src = fs.readFileSync(path.join(assetsDir, name), "utf8");
	if (src.includes(MARK) || src.includes("__stoatDfnWrap")) {
		entry = { name, src };
		break;
	}
}

if (!entry) {
	console.log(
		"voice changer patch: WARNING entry with the dfn wrapper not found; the panel is not installed",
	);
	process.exit(0);
}

// A boolean in the voice settings store plus the switch on the "Voice &
// Video" settings page, next to echo cancellation and automatic gain control.
// The store persists it like every other voice setting, so the panel can read
// it without its own storage key.
const SETTINGS = [
	{
		kind: "store",
		name: "voice settings default",
		from:
			'default(){return{echoCancellation:!0,noiseSupression:"enhanced",autoGainControl:!0,',
		to:
			'default(){return{echoCancellation:!0,noiseSupression:"enhanced",autoGainControl:!0,voiceChangerButton:!0,',
	},
	{
		kind: "store",
		name: "voice settings clean",
		from:
			'typeof e.autoGainControl=="boolean"&&(n.autoGainControl=e.autoGainControl),',
		to:
			'typeof e.autoGainControl=="boolean"&&(n.autoGainControl=e.autoGainControl),typeof e.voiceChangerButton=="boolean"&&(n.voiceChangerButton=e.voiceChangerButton),',
	},
	{
		kind: "store",
		name: "voice settings setter",
		from: 'set autoGainControl(e){this.set("autoGainControl",e)}',
		to:
			'set autoGainControl(e){this.set("autoGainControl",e)}set voiceChangerButton(e){this.set("voiceChangerButton",e)}',
	},
	{
		kind: "store",
		name: "voice settings getter",
		from: 'get autoGainControl(){return this.get().autoGainControl}',
		to:
			'get autoGainControl(){return this.get().autoGainControl}get voiceChangerButton(){return this.get().voiceChangerButton}',
	},
	{
		kind: "ui",
		name: "voice settings switch",
		from:
			'l(Ve,{icon:"blank",get action(){return l(Zn,{get checked(){return t.autoGainControl}})},onClick:()=>t.autoGainControl=!t.autoGainControl,get children(){return l(b,{id:"Sv3Svr"})}})',
		to:
			'l(Ve,{icon:"blank",get action(){return l(Zn,{get checked(){return t.autoGainControl}})},onClick:()=>t.autoGainControl=!t.autoGainControl,get children(){return l(b,{id:"Sv3Svr"})}}),l(Ve,{icon:"blank",get action(){return l(Zn,{get checked(){return t.voiceChangerButton}})},onClick:()=>t.voiceChangerButton=!t.voiceChangerButton,get children(){return"Показывать кнопку voice changer"}})',
	},
];

const entryName = entry.name;
let after = entry.src;
let changed = false;

if (!after.includes(MARK)) {
	after = SNIPPET + "\n" + after;
	changed = true;
}

const applied = { store: true, ui: true };
for (const item of SETTINGS) {
	if (after.includes(item.to)) continue;
	if (!after.includes(item.from)) {
		applied[item.kind] = false;
		console.log(`voice changer patch: WARNING ${item.name} anchor not found`);
		continue;
	}
	after = after.replace(item.from, item.to);
	changed = true;
}

if (!changed) {
	console.log("voice changer patch: bundle already patched, nothing to do");
	process.exit(0);
}
fs.writeFileSync(path.join(assetsDir, entryName), after);

// Retag the entry so caches cannot hand out the previous bundle. Tags from the
// other passes are preserved; lazy chunks that import the entry must move to
// the same URL, otherwise the browser evaluates a second copy of the app.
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
	console.log(`voice changer patch: WARNING ${entryName} is not referenced from index.html`);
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
		console.log(`voice changer patch: retagged entry import in ${name} (${changed})`);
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
	console.log("voice changer patch: WARNING no matching service worker entries");
}

console.log(
	`voice changer patch: ${entryName}; settings=${applied.store ? "yes" : "no"}` +
		`; ui=${applied.ui ? "yes" : "no"}; service worker revisions bumped: ${bumped}`,
);
