// Tests for web/emoji-picker-patch.js. Run with: node --test web/test
//
// The patch rewrites the minified effect that selects the previewed emoji in
// the picker, so the fixture mimics the shape of the upstream bundle instead of
// importing the real one. The replaced effect is then executed with fake
// signals to check that it follows the search results and leaves a hovered
// emoji alone.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const WEB = path.join(__dirname, "..");
const PATCH = path.join(WEB, "emoji-picker-patch.js");

const EFFECT =
	"We(()=>{if(J6()!==null)return;const g=m().find(p=>p.t===2||p.t===4)??null;CY(g)})";

function fixture(t, options = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "stoat-emoji-picker-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const assets = path.join(root, "assets");
	fs.mkdirSync(assets, { recursive: true });
	fs.writeFileSync(
		path.join(assets, "index-test.js"),
		[
			"let d,h;",
			`function picker(list) { return ${EFFECT},l(Ff,{get items(){return m()},scrollTarget:h,itemSize:{height:40,width:40}}) }`,
		].join("\n"),
	);
	fs.writeFileSync(
		path.join(root, "index.html"),
		'<!doctype html><script type="module" src="./assets/index-test.js?v=soundboard-patch-17"></script>',
	);
	fs.writeFileSync(
		path.join(root, "serviceWorker.js"),
		options.swUrl
			? `{"revision":null,"url":"${options.swUrl}"},{"revision":null,"url":"index.html"}`
			: '{"revision":null,"url":"assets/index-test.js"},{"revision":null,"url":"index.html"}',
	);

	return {
		root,
		bundle: path.join(assets, "index-test.js"),
		run() {
			execFileSync(process.execPath, [PATCH], {
				env: { ...process.env, EMOJI_PICKER_WEB_DIR: root },
				stdio: "pipe",
			});
		},
	};
}

test("effect follows the filtered list and resets the grid scroll", (t) => {
	const { bundle, run } = fixture(t);
	run();

	const source = fs.readFileSync(bundle, "utf8");
	assert.match(source, /__stoatEmojiPickerItems/);
	assert.match(source, /__stoatEmojiPickerItems\.includes\(J6\(\)\)/);
	assert.match(source, /h&&\(h\.scrollTop=0\)/);
	assert.ok(!source.includes("if(J6()!==null)return;const g=m()"), "old effect is gone");

	const body = source.match(/We\(\(\)=>\{([^}]*)\}\)/)[1];
	const runEffect = new Function("J6", "CY", "m", "h", body);

	const list = [
		{ t: 0, server: {} },
		{ t: 2, emoji: { id: "rofl" } },
		{ t: 4, name: "cat", text: "🐈" },
	];
	let hovered = null;
	const scroll = { scrollTop: 120 };
	const env = [() => hovered, (value) => (hovered = value), () => list, scroll];

	runEffect(...env);
	assert.equal(hovered, list[1], "first result is selected when nothing is hovered");
	assert.equal(scroll.scrollTop, 0, "grid starts at the first row");

	hovered = list[2];
	scroll.scrollTop = 77;
	runEffect(...env);
	assert.equal(hovered, list[2], "a hovered emoji stays selected");
	assert.equal(scroll.scrollTop, 77, "hovering does not move the grid");

	// A new query produces a new list with new item objects.
	const filtered = [{ t: 4, name: "smile", text: "😀" }];
	scroll.scrollTop = 40;
	runEffect(() => hovered, (value) => (hovered = value), () => filtered, scroll);
	assert.equal(hovered, filtered[0], "selection moves to the first search result");
	assert.equal(scroll.scrollTop, 0, "search scrolls back to the top");
});

test("service worker revision is bumped and a query string is preserved", (t) => {
	const { root, run } = fixture(t, {
		swUrl: "assets/index-test.js?v=soundboard-patch-17",
	});
	run();

	const sw = fs.readFileSync(path.join(root, "serviceWorker.js"), "utf8");
	assert.match(
		sw,
		/"revision":"emoji-picker-patch-1","url":"assets\/index-test\.js\?v=soundboard-patch-17"/,
	);
});

test("a second run does not rewrite the bundle", (t) => {
	const { bundle, run } = fixture(t);
	run();
	const first = fs.readFileSync(bundle, "utf8");
	run();
	assert.equal(fs.readFileSync(bundle, "utf8"), first);
});

test("a bundle without the picker effect is left untouched", (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "stoat-emoji-picker-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const assets = path.join(root, "assets");
	fs.mkdirSync(assets, { recursive: true });
	const bundle = path.join(assets, "index-other.js");
	fs.writeFileSync(bundle, "const a=1;");
	fs.writeFileSync(path.join(root, "serviceWorker.js"), "[]");

	assert.doesNotThrow(() =>
		execFileSync(process.execPath, [PATCH], {
			env: { ...process.env, EMOJI_PICKER_WEB_DIR: root },
			stdio: "pipe",
		}),
	);
	assert.equal(fs.readFileSync(bundle, "utf8"), "const a=1;");
});
