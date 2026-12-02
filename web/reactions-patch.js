// Adds a short pop animation when a message reaction appears in the web build.
//
// Reaction chips do not have stable class names: the app compiles its styles to
// atomic classes (fNDqnw = height:33px, gOTXDq = transition:..., ...), so there
// is nothing to target by name. The stable anchor is the "add reaction" button:
// it is rendered as
//
//   <div>                     <- row, flex-wrap, &:hover .add { opacity: 1 }
//     <div>                   <- tooltip wrapper of a reaction chip
//       <div class="...">     <- chip: <img class="emoji"> + count
//     ...
//     <div>                   <- click wrapper
//       <div class="... add"> <- add button
//
// The `add` class is literal in the bundle (T6e in the minified code), and the
// CSS rule `&:hover .add` above it proves it survives the style compiler.
//
// The patch appends one keyframes block and one selector to the CSS asset
// referenced from index.html. The CSS keeps its hashed file name after the
// edit, so the precache revision in serviceWorker.js is bumped; otherwise a
// PWA that already has the old copy would keep it forever (same reason as
// emoji-patch.js).
//
// Runs on every container start (see `web.command` in compose.yml), after the
// image's own inject.js and after emoji-patch.js.

const fs = require("fs");
const path = require("path");

const DIR = "/app/dist_injected";
const TAG = "reactions-patch-1";
const MARK = "stoat-reaction-pop";

const CSS = `
/* ${MARK}: pop-in for message reactions (reactions-patch.js) */
@keyframes ${MARK} {
	0% { transform: scale(0.65); opacity: 0; }
	60% { transform: scale(1.12); opacity: 1; }
	100% { transform: scale(1); opacity: 1; }
}

div:has(> div > .add) > div:has(img.emoji) {
	animation: ${MARK} 180ms cubic-bezier(0.2, 0, 0, 1) both;
	transform-origin: 50% 50%;
}

@media (prefers-reduced-motion: reduce) {
	div:has(> div > .add) > div:has(img.emoji) {
		animation: none;
	}
}
`;

const indexFile = path.join(DIR, "index.html");

if (!fs.existsSync(indexFile)) {
	console.log("reactions patch: index.html not found, nothing to do");
	process.exit(0);
}

const html = fs.readFileSync(indexFile, "utf8");
const cssFiles = [...html.matchAll(/href="(\/assets\/[^"?]+\.css)(?:\?[^"]*)?"/g)].map(
	(m) => path.join(DIR, m[1].replace(/^\//, "")),
);

if (cssFiles.length === 0) {
	console.log("reactions patch: no CSS assets in index.html, nothing to do");
	process.exit(0);
}

const changed = [];

for (const file of cssFiles) {
	if (!fs.existsSync(file)) {
		console.log(`reactions patch: WARNING missing ${file}`);
		continue;
	}

	const before = fs.readFileSync(file, "utf8");
	if (before.includes(MARK)) continue;

	fs.writeFileSync(file, before + CSS);
	changed.push(path.basename(file));
}

if (changed.length === 0) {
	console.log("reactions patch: CSS already patched, nothing to do");
	process.exit(0);
}

const swFile = path.join(DIR, "serviceWorker.js");
let bumped = 0;

if (fs.existsSync(swFile)) {
	let sw = fs.readFileSync(swFile, "utf8");

	for (const name of changed) {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		sw = sw.replace(
			new RegExp(`"revision":(null|"[^"]*"),("url":"assets/${escaped}")`, "g"),
			(_m, _rev, urlEntry) => {
				bumped += 1;
				return `"revision":"${TAG}",${urlEntry}`;
			},
		);
	}

	fs.writeFileSync(swFile, sw);
}

console.log(
	bumped
		? `reactions patch: ${changed.join(", ")}; service worker revisions bumped: ${bumped}`
		: `reactions patch: ${changed.join(", ")}; WARNING no matching service worker entries`,
);
