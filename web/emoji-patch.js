// Rewrites the Stoat web build so unicode emoji are loaded from our own domain.
//
// The build hardcodes `https://static.stoat.chat/emoji/<pack>/<code>.svg`, and
// that CDN stalls from this network (TLS completes, then no headers for tens of
// seconds). We point it at `/emoji/...` instead: Caddy proxies that to the
// emoji-cache service, which fetches each SVG once and then serves it from disk.
// The default pack moves to Twemoji (0.4-1.7 KB per file instead of ~50 KB).
//
// Runs on every container start (see `web.command` in compose.yml), after the
// image's own inject.js has produced dist_injected, so updating the image
// cannot silently undo the patch.
//
// The same pass also makes the desktop (Electron) build tolerant of a startup
// race. Stoat for Desktop sends its config over IPC on `did-finish-load`, i.e.
// after the page has already rendered; the bundle then reads
// `window.desktopConfig.get().windowState` / `.customFrame` and throws
// "Cannot read properties of undefined", leaving the app on a spinner forever.
// On a fast connection (ours) the render always wins the race. The replacements
// below turn those reads into optional ones, so a missing config is simply
// "not maximised / custom frame off" and the UI loads. Browsers never see
// `window.desktopConfig`, so the patched code is inert there.
//
// A subtlety: the app is a PWA served by a Workbox service worker. The precache
// manifest lists assets with `"revision":null` (they rely on their hashed file
// names). We edit a file but keep its name, so a client that already has the
// old copy would keep using it forever. Therefore the manifest revision of
// every bundle we touched is bumped to TAG: the service worker then differs,
// updates itself, and re-downloads the patched bundle.

const fs = require("fs");
const path = require("path");

const DIR = "/app/dist_injected";
const CDN = "https://static.stoat.chat/emoji/";
const TAG = "emoji-patch-2";

// [search, replacement] — desktop config read before Electron sends it.
const DESKTOP_FIXES = [
	[
		"window.desktopConfig.get().windowState.isMaximised",
		"(window.desktopConfig.get()?.windowState?.isMaximised)",
	],
	["window.desktopConfig?.get().customFrame", "window.desktopConfig?.get()?.customFrame"],
	["ne(window.desktopConfig.get())", "ne(window.desktopConfig.get()||{})"],
];

const assetsDir = path.join(DIR, "assets");
const candidates = fs
	.readdirSync(assetsDir)
	.filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

const changed = [];
const leftover = [];

for (const name of candidates) {
	const file = path.join(assetsDir, name);
	const before = fs.readFileSync(file, "utf8");
	let after = before
		.split(CDN)
		.join("/emoji/")
		.split('"appearance:unicode_emoji":"fluent-3d"')
		.join('"appearance:unicode_emoji":"twemoji"');

	for (const [search, replacement] of DESKTOP_FIXES) {
		after = after.split(search).join(replacement);
	}

	if (after !== before) {
		fs.writeFileSync(file, after);
		changed.push(name);
	}

	if (after.includes(CDN)) {
		leftover.push(name);
	}

	if (after.includes("window.desktopConfig.get().windowState")) {
		console.log(`emoji patch: WARNING desktop config read not patched in ${name}`);
	}
}

const swFile = path.join(DIR, "serviceWorker.js");

if (changed.length === 0) {
	console.log("emoji patch: bundles already patched, nothing to do");
} else {
	let sw = fs.readFileSync(swFile, "utf8");
	let bumped = 0;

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

	if (bumped === 0) {
		console.log(
			`emoji patch: WARNING patched ${changed.join(", ")} but found no matching service worker entries`,
		);
	} else {
		fs.writeFileSync(swFile, sw);
		console.log(
			`emoji patch: ${changed.join(", ")}; service worker revisions bumped: ${bumped}`,
		);
	}
}

// A short sanity check that the client will actually ask our server.
if (leftover.length) {
	console.log(`emoji patch: WARNING CDN URL still present in ${leftover.join(", ")}`);
}
