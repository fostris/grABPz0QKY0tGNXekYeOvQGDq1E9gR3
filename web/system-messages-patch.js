// Hides the "X started a call that lasted ..." system messages.
//
// The API creates one `call_started` system message per voice call and fills in
// `finished_at` when the call ends; the client renders either "started a call"
// or "started a call that lasted <relative time>". On this server the chat is
// mostly calls, so the message list drops that type before grouping: no row, no
// grouping artefact, and the old history is hidden too. The messages stay in the
// database — stopping their creation needs an API rebuild — they are just not
// shown.
//
// Runs on every container start (see `web.command` in compose.yml), next to the
// other patches. `dist_injected` is recreated from `dist` on every start, so the
// patch always applies to a fresh copy.
//
// The message list lives in the entry bundle. Its URL, the service-worker
// revisions and the lazy chunks that import the entry by name all move to a new
// tag, otherwise a cached copy would keep the old code and a chunk importing the
// previous URL would evaluate the whole app twice.

const fs = require("fs");
const path = require("path");

const DIR = process.env.SYSTEM_MESSAGES_WEB_DIR || "/app/dist_injected";
const TAG = "system-messages-patch-1";

const MARK = '.filter(qt=>qt.systemMessage?.type!=="call_started")';
const FROM = ",Nt=o();Nt.forEach((qt,nr)=>{";
const TO = `,Nt=o()${MARK};Nt.forEach((qt,nr)=>{`;

const assetsDir = path.join(DIR, "assets");
const htmlFile = path.join(DIR, "index.html");
const swFile = path.join(DIR, "serviceWorker.js");

let html = fs.readFileSync(htmlFile, "utf8");
const entry = html.match(/<script[^>]*(?:src|href)="[^"]*assets\/(index-[^"?]+\.js)[^"]*"/);

if (!entry) {
	console.log("system messages patch: WARNING entry bundle is not referenced from index.html");
	process.exit(0);
}

const entryName = entry[1];
const entryFile = path.join(assetsDir, entryName);
let bundle = fs.readFileSync(entryFile, "utf8");

if (bundle.includes(MARK)) {
	console.log(`system messages patch: ${entryName} already patched, nothing to do`);
	process.exit(0);
}

if (!bundle.includes(FROM)) {
	console.log(`system messages patch: WARNING message list anchor not found in ${entryName}`);
	process.exit(0);
}

bundle = bundle.replace(FROM, TO);
fs.writeFileSync(entryFile, bundle);

// Compose the revision instead of replacing it: the other patches put their own
// tags there, and dropping them would make the service worker re-download
// already-cached bundles.
function tagged(revision) {
	const base = !revision || revision === "null" ? "" : revision;
	return base.split("+").includes(TAG) ? base : base ? `${base}+${TAG}` : TAG;
}

function escapeRe(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

let finalTag = null;
let bumped = 0;

const htmlRe = new RegExp(
	`((?:src|href)="[./]*assets/${escapeRe(entryName)})(?:\\?v=([^"]*))?(")`,
	"g",
);
html = html.replace(htmlRe, (_m, url, revision, close) => {
	finalTag = tagged(revision);
	return `${url}?v=${finalTag}${close}`;
});
if (!finalTag) {
	console.log(`system messages patch: WARNING ${entryName} is not referenced from index.html`);
	process.exit(0);
}
fs.writeFileSync(htmlFile, html);

let sw = fs.readFileSync(swFile, "utf8");
const swEntryRe = new RegExp(
	`"revision":(null|"[^"]*"),"url":"assets/${escapeRe(entryName)}(?:\\?[^"]*)?"`,
	"g",
);
sw = sw.replace(swEntryRe, (_m, revision) => {
	bumped += 1;
	const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
	finalTag = finalTag || value;
	return `"revision":"${value}","url":"assets/${entryName}?v=${value}"`;
});

for (const name of fs.readdirSync(assetsDir)) {
	if (!name.endsWith(".js") || name === entryName) continue;
	const file = path.join(assetsDir, name);
	const src = fs.readFileSync(file, "utf8");
	const importRe = new RegExp(`(["']\\./${escapeRe(entryName)})(?:\\?v=[^"']*)?(["'])`, "g");
	let next = src;
	let changed = 0;
	next = next.replace(importRe, (_m, prefix, quote) => {
		changed += 1;
		return `${prefix}?v=${finalTag}${quote}`;
	});
	if (next === src) continue;
	fs.writeFileSync(file, next);

	const chunkRe = new RegExp(
		`"revision":(null|"[^"]*"),"url":"assets/${escapeRe(name)}(?:\\?[^"]*)?"`,
		"g",
	);
	sw = sw.replace(chunkRe, () => {
		bumped += 1;
		return `"revision":"${finalTag}","url":"assets/${name}?v=${finalTag}"`;
	});
}

sw = sw.replace(/"revision":(null|"[^"]*"),"url":"index\.html"/g, (_m, revision) => {
	bumped += 1;
	const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
	return `"revision":"${value}","url":"index.html"`;
});

if (bumped > 0) {
	fs.writeFileSync(swFile, sw);
} else {
	console.log("system messages patch: WARNING no matching service worker entries");
}

console.log(
	`system messages patch: ${entryName}; call_started messages hidden;` +
		` entry ${finalTag}; service worker entries bumped: ${bumped}`,
);
