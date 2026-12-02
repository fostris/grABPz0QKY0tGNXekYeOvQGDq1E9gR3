// Tests for the voice changer wiring in web/dfn-patch.js and
// web/voice-changer-patch.js. Run with: node --test web/test
//
// The browser snippets live inside String.raw templates, so they are
// evaluated here in a small fake window/localStorage environment. The bundle
// passes are run for real against a synthetic dist_injected tree.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const WEB = path.join(__dirname, "..");
const DFN_PATCH = path.join(WEB, "dfn-patch.js");
const PANEL_PATCH = path.join(WEB, "voice-changer-patch.js");

function snippet(file) {
	const source = fs.readFileSync(file, "utf8");
	const match = source.match(/const SNIPPET = String\.raw`([\s\S]*?)`;/);
	assert.ok(match, `SNIPPET not found in ${path.basename(file)}`);
	return match[1];
}

function makeVoice() {
	const store = {};
	const localStorage = {
		getItem: (key) => (key in store ? store[key] : null),
		setItem: (key, value) => {
			store[key] = String(value);
		},
	};
	const window = {};
	new Function("window", "localStorage", snippet(DFN_PATCH))(window, localStorage);
	assert.ok(window.__stoatVoiceChanger, "window.__stoatVoiceChanger is published");
	return { api: window.__stoatVoiceChanger, window, store, localStorage };
}

function makeInCall(window) {
	let restarts = 0;
	window.__stoatRoom = {
		state: "connected",
		localParticipant: {
			getTrackPublication: () => ({
				audioTrack: {
					restartTrack: () => {
						restarts += 1;
					},
				},
			}),
		},
	};
	return () => restarts;
}

test("stored pitch is clamped and returned", () => {
	const localStorage = {
		getItem: () => JSON.stringify({ enabled: true, pitchSemiTones: 99 }),
		setItem: () => {},
	};
	const window = {};
	new Function("window", "localStorage", snippet(DFN_PATCH))(window, localStorage);
	assert.deepEqual(window.__stoatVoiceChanger.get(), {
		enabled: true,
		pitchSemiTones: 12,
	});
});

test("pitch changes inside the pipeline are pushed live", async () => {
	const { api, window } = makeVoice();
	makeInCall(window);
	const pushes = [];
	const processor = {
		setModuleConfig: (moduleId, config) => {
			pushes.push({ moduleId, config });
			return Promise.resolve();
		},
	};

	api._attach(processor, { noiseSupression: "deepfilter" });
	api.set({ enabled: true, pitchSemiTones: -4 });
	await new Promise((resolve) => setTimeout(resolve, 150));

	assert.ok(
		pushes.some(
			(entry) =>
				entry.moduleId === "soundtouch" &&
				entry.config.enabled === true &&
				entry.config.pitchSemiTones === -4,
		),
		"setModuleConfig('soundtouch') was called with the new pitch",
	);
	assert.equal(api.status().active, true);
	assert.equal(api.status().pending, false);
});

test("leaving the pipeline restarts the mic, pitch alone does not", () => {
	const { api, window } = makeVoice();
	const restarts = makeInCall(window);
	const processor = { setModuleConfig: () => Promise.resolve() };

	api._attach(processor, { noiseSupression: "enhanced" });
	api.set({ enabled: true, pitchSemiTones: 3 });
	assert.equal(restarts(), 0, "already inside the pipeline");

	api.set({ pitchSemiTones: 5 });
	assert.equal(restarts(), 0, "a pitch change must not restart the microphone");

	api.set({ enabled: false, pitchSemiTones: 0 });
	assert.equal(restarts(), 1, "enhanced mode has no reason to keep the pipeline");
	assert.equal(api.status().pending, true);

	api._detach(processor);
	assert.equal(api.status().pending, false);
});

test("enabling outside the pipeline restarts the mic once", () => {
	const { api, window } = makeVoice();
	const restarts = makeInCall(window);

	api.set({ enabled: true, pitchSemiTones: 4 });
	assert.equal(restarts(), 1);
	assert.equal(api.status().pipeline, false, "no processor is attached yet");
});

test("bundle passes install the wrapper and the panel, with cache tags", (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "stoat-voice-changer-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const assets = path.join(root, "assets");
	const src = path.join(root, "src");
	fs.mkdirSync(assets, { recursive: true });
	fs.mkdirSync(src, { recursive: true });
	fs.writeFileSync(path.join(src, "soundtouch.wasm"), Buffer.alloc(0));

	fs.writeFileSync(
		path.join(assets, "index-test.js"),
		[
			'const iOe=["disabled","browser","enhanced"];',
			'const opts={enhanced:{title:l(b,{id:"4yv9An"}),description:l(b,{id:"leFZxB"}),shortDesc:l(b,{id:"-IScY0"})}};',
			"function build(CEe){this.voiceProcessor=new CEe(this.#e);}",
			'default(){return{echoCancellation:!0,noiseSupression:"enhanced",autoGainControl:!0,screenShareQuality:"low"}}',
			'clean(e){const n=this.default();return typeof e.autoGainControl=="boolean"&&(n.autoGainControl=e.autoGainControl),n}',
			'set autoGainControl(e){this.set("autoGainControl",e)}',
			'get autoGainControl(){return this.get().autoGainControl}',
			'function PEe(){return l(Ve,{icon:"blank",get action(){return l(Zn,{get checked(){return t.autoGainControl}})},onClick:()=>t.autoGainControl=!t.autoGainControl,get children(){return l(b,{id:"Sv3Svr"})}})}}',
		].join("\n"),
	);
	fs.writeFileSync(
		path.join(root, "index.html"),
		'<!doctype html><script type="module" src="./assets/index-test.js?v=soundboard-patch-17"></script>',
	);
	fs.writeFileSync(
		path.join(root, "serviceWorker.js"),
		'{"revision":"soundboard-patch-17","url":"assets/index-test.js"},' +
			'{"revision":"soundboard-patch-17","url":"index.html"}',
	);

	const env = {
		...process.env,
		DFN_WEB_DIR: root,
		DFN_SRC_DIR: src,
		VOICE_CHANGER_WEB_DIR: root,
	};
	execFileSync(process.execPath, [DFN_PATCH], { env, stdio: "pipe" });
	execFileSync(process.execPath, [PANEL_PATCH], { env, stdio: "pipe" });

	const bundle = fs.readFileSync(path.join(assets, "index-test.js"), "utf8");
	assert.match(bundle, /window\.__stoatDfnWrap\(this\.#e,CEe\)/);
	assert.match(bundle, /__stoatDfnPatch/);
	assert.match(bundle, /__stoatVoiceChangerPatch/);
	assert.match(bundle, /"deepfilter"/);

	// Voice settings: the field, its persistence and the switch on the page.
	assert.match(bundle, /voiceChangerButton:!0/);
	assert.match(bundle, /typeof e\.voiceChangerButton=="boolean"/);
	assert.match(bundle, /set voiceChangerButton\(e\)\{this\.set\("voiceChangerButton",e\)\}/);
	assert.match(bundle, /get voiceChangerButton\(\)\{return this\.get\(\)\.voiceChangerButton\}/);
	assert.match(bundle, /Показывать кнопку voice changer/);

	const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
	assert.match(html, /\?v=.*dfn-patch-2/);
	assert.match(html, /\?v=.*voice-changer-patch-2/);

	const sw = fs.readFileSync(path.join(root, "serviceWorker.js"), "utf8");
	assert.match(sw, /"revision":"[^"]*dfn-patch-2[^"]*","url":"assets\/index-test\.js\?v=/);
	assert.match(sw, /"revision":"[^"]*voice-changer-patch-2[^"]*","url":"index\.html"/);

	const before = bundle;
	execFileSync(process.execPath, [DFN_PATCH], { env, stdio: "pipe" });
	execFileSync(process.execPath, [PANEL_PATCH], { env, stdio: "pipe" });
	assert.equal(
		fs.readFileSync(path.join(assets, "index-test.js"), "utf8"),
		before,
		"a second run must not prepend the snippets twice",
	);
});
