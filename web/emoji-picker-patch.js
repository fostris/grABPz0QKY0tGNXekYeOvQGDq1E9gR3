// Keeps the emoji picker preview in sync with the search results.
//
// Upstream picks the previewed emoji only while nothing is hovered:
//
//   createEffect(() => {
//     if (hoveredItem() !== null) return;
//     setHoveredItem(items().find((item) => item.t === 2 || item.t === 4) ?? null);
//   });
//
// The picker opens with the first emoji of the list already selected, so from
// then on `hoveredItem` is never null and the preview bar under the grid never
// changes. Typing in "Search for emojis..." filters the grid correctly, but the
// bar still shows the emoji that was selected when the picker opened (on our
// server that is the first custom emoji, `:rofl:`), which looks like the search
// always returns the same emoji.
//
// The replacement re-reads the list on every run and, when the selected emoji
// is not part of the new results, selects the first result and scrolls the grid
// back to the top. Hovering still wins: if the pointer is over an emoji that is
// in the list, the effect leaves the selection alone.
//
// The bundle is minified and names change with every image build, so the pass
// matches the shape of the effect and reuses the captured scroll variable
// instead of hardcoding identifiers. It runs on every container start after
// emoji-patch.js, and bumps the service worker revision of the bundle it edits
// so PWA clients pick up the new file (same reason as emoji-patch.js).

const fs = require("fs");
const path = require("path");

const DIR = process.env.EMOJI_PICKER_WEB_DIR || "/app/dist_injected";
const TAG = "emoji-picker-patch-1";
const MARK = "__stoatEmojiPickerItems";

// if (hovered() !== null) return; const item = items().find((x) => x.t === 2 || x.t === 4) ?? null; setHovered(item)
const EFFECT =
	/if\((\w+)\(\)!==null\)return;const (\w+)=(\w+)\(\)\.find\((\w+)=>\4\.t===2\|\|\4\.t===4\)\?\?null;(\w+)\(\2\)/;

const assetsDir = path.join(DIR, "assets");
if (!fs.existsSync(assetsDir)) {
	console.log(`emoji picker patch: WARNING ${assetsDir} not found, nothing to do`);
	process.exit(0);
}

const bundles = fs
	.readdirSync(assetsDir)
	.filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

const changed = [];
let already = 0;

for (const name of bundles) {
	const file = path.join(assetsDir, name);
	const before = fs.readFileSync(file, "utf8");

	if (before.includes(MARK)) {
		already += 1;
		continue;
	}

	const effect = EFFECT.exec(before);
	if (!effect) continue;

	const [, hovered, , list, param, setHovered] = effect;

	// The emoji grid is the VirtualContainer whose scrollTarget is the list
	// accessor captured above; the server rail uses a different one.
	const scroll = new RegExp(
		`get items\\(\\)\\{return ${list}\\(\\)\\},scrollTarget:(\\w+)`,
	).exec(before);

	const replacement = [
		`const ${MARK}=${list}();`,
		`if(${hovered}()!==null&&${MARK}.includes(${hovered}()))return;`,
		`const ${MARK}First=${MARK}.find(${param}=>${param}.t===2||${param}.t===4)??null;`,
		scroll ? `${scroll[1]}&&(${scroll[1]}.scrollTop=0);` : "",
		`${setHovered}(${MARK}First)`,
	].join("");

	const after = before.replace(effect[0], replacement);
	if (after === before) continue;

	fs.writeFileSync(file, after);
	changed.push(name);
}

if (changed.length === 0) {
	console.log(
		already
			? `emoji picker patch: ${already} bundle(s) already patched, nothing to do`
			: "emoji picker patch: WARNING picker effect not found, nothing to do",
	);
	process.exit(0);
}

const swFile = path.join(DIR, "serviceWorker.js");
let bumped = 0;

if (fs.existsSync(swFile)) {
	let sw = fs.readFileSync(swFile, "utf8");

	for (const name of changed) {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		sw = sw.replace(
			new RegExp(
				`"revision":(null|"[^"]*"),("url":"assets/${escaped}(?:\\?[^"]*)?")`,
				"g",
			),
			(_m, _rev, urlEntry) => {
				bumped += 1;
				return `"revision":"${TAG}",${urlEntry}`;
			},
		);
	}

	if (bumped > 0) fs.writeFileSync(swFile, sw);
}

console.log(
	bumped
		? `emoji picker patch: ${changed.join(", ")}; service worker revisions bumped: ${bumped}`
		: `emoji picker patch: ${changed.join(", ")}; WARNING no matching service worker entries`,
);
