// Keeps status changes working when the client runs into its own rate limit.
//
// PATCH /users/@me sits in the "user_edit" bucket: 2 requests per 10 seconds
// (crates/delta/src/util/ratelimits.rs in stoatchat/stoatchat, v0.16.5:
// "user_edit" => 2). The web client does not say anything when the third
// request inside a window comes back 429: the menu closes, no UserUpdate
// arrives and the badge keeps the old status. Two quick clicks ("Неактивен",
// then "В сети") are enough to lose the second one.
//
// This pass prepends a small fetch wrapper to the app bundle. It:
//  - retries PATCH /users/@me after the server's retry_after (10 s bucket),
//  - serialises those PATCHes, so one user's clicks cannot overtake each
//    other and the last click always wins,
//  - coalesces status-only PATCHes: a burst of clicks settles on the newest
//    status instead of spending a 10 s bucket on every intermediate one.
//
// Runs on every container start (web.command), after emoji-patch.js. The
// service worker revision of the touched bundle is bumped, otherwise clients
// with a cached copy would keep the unpatched code (see emoji-patch.js).

const fs = require("fs");
const path = require("path");

const DIR = "/app/dist_injected";
const TAG = "status-patch-1";
const MARK = "__stoatStatusPatch";

const SNIPPET = String.raw`(() => {
	if (window.__stoatStatusPatch) return;
	window.__stoatStatusPatch = true;

	const origFetch = window.fetch.bind(window);
	const MAX_RETRIES = 5;
	const SELF_PATCH = /\/api\/users\/@me(?:[?#]|$)/;

	const isSelfPatch = (input, init) => {
		const url = typeof input === "string" ? input : (input && input.url) || "";
		const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
		return method === "PATCH" && SELF_PATCH.test(url);
	};

	// Status-only edit: {status:{presence?,text?}} with no other fields.
	const isStatusOnly = (input, init) => {
		if (!init || typeof init.body !== "string") return false;
		try {
			const body = JSON.parse(init.body);
			const keys = Object.keys(body || {});
			if (keys.length !== 1 || keys[0] !== "status") return false;
			return !!body.status && typeof body.status === "object";
		} catch (e) {
			return false;
		}
	};

	const retryAfter = async (res) => {
		let ms = 10000;
		try {
			const body = await res.clone().json();
			if (body && Number.isFinite(body.retry_after)) {
				ms = Math.min(15000, Math.max(250, body.retry_after + 200));
			}
		} catch (e) {}
		return ms;
	};

	let queue = [];
	let running = false;

	const jobOf = (input, init, status) =>
		new Promise((resolve, reject) => {
			queue.push({ input, init, status, resolve, reject });
			pump();
		});

	async function pump() {
		if (running) return;
		running = true;
		try {
			while (queue.length) {
				let jobs;
				if (queue[0].status) {
					let end = 1;
					while (end < queue.length && queue[end].status) end++;
					jobs = queue.slice(0, end);
					queue = queue.slice(end);
				} else {
					jobs = [queue.shift()];
				}

				let job = jobs[jobs.length - 1];
				let attempt = 0;
				for (;;) {
					let res;
					try {
						res = await origFetch(job.input, job.init);
					} catch (err) {
						jobs.forEach((j) => j.reject(err));
						break;
					}
					if (res.status !== 429 || attempt++ >= MAX_RETRIES) {
						jobs.forEach((j) => j.resolve(res.clone()));
						break;
					}
					const ms = await retryAfter(res);
					console.log("[status-patch] PATCH /users/@me hit the rate limit, retrying in " + ms + " ms");
					await new Promise((r) => setTimeout(r, ms));
					// Newer status clicks that arrived while we waited replace this one.
					while (queue.length && queue[0].status) jobs.push(queue.shift());
					job = jobs[jobs.length - 1];
				}
			}
		} finally {
			running = false;
			if (queue.length) pump();
		}
	}

	window.fetch = function (input, init) {
		if (!isSelfPatch(input, init)) return origFetch(input, init);
		return jobOf(input, init, isStatusOnly(input, init));
	};
})();`;

const assetsDir = path.join(DIR, "assets");
const candidates = fs
	.readdirSync(assetsDir)
	.filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

const changed = [];

for (const name of candidates) {
	const file = path.join(assetsDir, name);
	const before = fs.readFileSync(file, "utf8");
	if (before.includes(MARK)) continue;
	fs.writeFileSync(file, SNIPPET + "\n" + before);
	changed.push(name);
}

const swFile = path.join(DIR, "serviceWorker.js");

if (changed.length === 0) {
	console.log("status patch: bundles already patched, nothing to do");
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
		console.log("status patch: WARNING found no matching service worker entries");
	} else {
		fs.writeFileSync(swFile, sw);
		console.log(`status patch: ${changed.join(", ")}; service worker revisions bumped: ${bumped}`);
	}
}
