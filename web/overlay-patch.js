// Adds the participant overlay client to the Stoat web build.
//
// The desktop client (AviaClient) creates a small frameless always-on-top
// window; this script feeds it the roster of the voice channel you are in. The
// roster is read from the gateway traffic the client already receives, so no
// second session is opened. In a browser `window.native.overlayPush` does not
// exist and web/overlay-client.js quietly does nothing.
//
// Runs on every container start (see `web.command` in compose.yml), after the
// image's inject.js and the other patches. dist_injected is recreated from dist
// on every start, so the patch always applies to a fresh copy.
//
// The script is a separate same-origin file rather than a prepended chunk: it
// has to run before the entry module creates its WebSocket, and a classic
// script placed before the module script does exactly that. index.html gets a
// new service-worker revision, otherwise a client with a cached copy would
// never see the injected tag.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DIR = process.env.OVERLAY_WEB_DIR || "/app/dist_injected";
const CLIENT = process.env.OVERLAY_CLIENT || "/opt/overlay-client.js";
const VERSION = "overlay-patch-1";

const htmlFile = path.join(DIR, "index.html");
const swFile = path.join(DIR, "serviceWorker.js");

const clientSource = fs.readFileSync(CLIENT, "utf8");
const hash = crypto.createHash("sha256").update(clientSource).digest("hex").slice(0, 10);
const TAG = `${VERSION}-${hash}`;

fs.writeFileSync(path.join(DIR, "overlay-client.js"), clientSource);

let html = fs.readFileSync(htmlFile, "utf8");
const entry = html.match(/<script[^>]*src="[^"]*assets\/(index-[^"?]+\.js)[^"]*"[^>]*><\/script>/);

if (!entry) {
	console.log("overlay patch: WARNING entry bundle is not referenced from index.html");
	process.exit(0);
}

const tag = `<script src="/overlay-client.js?v=${TAG}"></script>`;

if (html.includes("overlay-client.js")) {
	html = html.replace(
		/<script[^>]*src="[^"]*overlay-client\.js[^"]*"[^>]*><\/script>/,
		tag,
	);
} else {
	html = html.replace(entry[0], `${tag}\n  ${entry[0]}`);
}
fs.writeFileSync(htmlFile, html);

// Compose the revision instead of replacing it: the other patches put their own
// tags there, and dropping them would make the service worker re-download
// already-cached bundles.
function tagged(revision) {
	const base = !revision || revision === "null" ? "" : revision;
	return base.split("+").includes(TAG) ? base : base ? `${base}+${TAG}` : TAG;
}

let sw = fs.readFileSync(swFile, "utf8");
let bumped = 0;
sw = sw.replace(/"revision":(null|"[^"]*"),"url":"index\.html"/g, (_m, revision) => {
	bumped += 1;
	const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
	return `"revision":"${value}","url":"index.html"`;
});

if (bumped > 0) {
	fs.writeFileSync(swFile, sw);
} else {
	console.log("overlay patch: WARNING index.html entry not found in the service worker manifest");
}

const written = fs.readFileSync(htmlFile, "utf8");
console.log(
	`overlay patch: ${path.basename(entry[1])}; client ${hash};` +
		` ${written.includes("overlay-client.js") ? "injected" : "WARNING not injected"};` +
		` service worker entries bumped: ${bumped}`,
);
