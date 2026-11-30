// Russian localisation for the Stoat web client.
//
// The client ships Lingui catalogs as JSON inside hashed chunks: the English
// source strings live in the entry bundle (`LP=JSON.parse(`{...}`)`) and each
// locale has its own `messages-*.js` chunk referenced from the entry as
// `"./catalogs/ru/messages.ts": () => import("./messages-XXXX.js")`. The
// bundled Russian catalog is complete except for a handful of strings that the
// upstream translators never translated, and some UI labels bypass Lingui
// entirely (plain string literals in the compiled SolidJS bundle, e.g.
// "Direct Messages").
//
// This pass runs on every container start, after the other patches:
//  1. merges web/i18n-ru.json into the Russian catalog chunk;
//  2. rewrites the hardcoded display literals from web/i18n-ui.json in the
//     entry bundle, but only where they are used as display props
//     (children/title/placeholder/...), never as logic keys;
//  3. serves our own changelog (web/changelog.json) instead of the upstream
//     changelog.stoat.chat host: the settings entry "What's New" and the
//     one-time popup after login fetch it;
//  4. bumps the service worker revision of the catalog chunk so clients with a
//     cached copy fetch the patched one (the chunk keeps its build-time name).
//
// The container's inject.js recreates dist_injected from dist on every start,
// so the patch always applies to a fresh copy.

const fs = require("fs");
const path = require("path");

const DIR = process.env.I18N_WEB_DIR || "/app/dist_injected";
const TAG = "i18n-patch-7";
const LOCALE = process.env.I18N_LOCALE || "ru";
const CATALOG_FILE = process.env.I18N_CATALOG || "/opt/i18n-ru.json";
const UI_FILE = process.env.I18N_UI || "/opt/i18n-ui.json";
const CHANGELOG_FILE = process.env.I18N_CHANGELOG || "/opt/changelog.json";

const DISPLAY_PROPS = [
  "children",
  "title",
  "content",
  "placeholder",
  "alt",
  "label",
  "text",
  "description",
  "ariaLabel",
  "aria-label",
  "tooltip",
  "message",
  "empty",
  "heading",
  "subtitle",
  "fallback",
  "actionText",
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A template literal decodes escapes: `\\` becomes `\`, `` \` `` a backtick and
// `\$` a dollar; any other `\X` is kept so JSON sees the same escape sequence.
function decodeTemplate(src, startQuote) {
  let out = "";
  for (let i = startQuote + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === "`") out += "`";
      else if (next === "\\") out += "\\";
      else if (next === "$") out += "$";
      else out += ch + next;
      i += 1;
      continue;
    }
    if (ch === "`") return { text: out, end: i };
    out += ch;
  }
  throw new Error("unterminated template literal");
}

// Inverse of decodeTemplate: the JSON text must survive template decoding, so
// every backslash is doubled and backticks / `${` are escaped.
function encodeTemplate(jsonText) {
  return jsonText.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (fallback !== undefined) return fallback;
    throw err;
  }
}

const assetsDir = path.join(DIR, "assets");
if (!fs.existsSync(assetsDir)) {
  console.log(`i18n patch: WARNING ${assetsDir} not found, nothing to do`);
  process.exit(0);
}

const bundles = fs
  .readdirSync(assetsDir)
  .filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

// The entry bundle is the one that carries the English catalog.
let entryName = null;
let entrySrc = null;
for (const name of bundles) {
  const src = fs.readFileSync(path.join(assetsDir, name), "utf8");
  if (src.includes("LP=JSON.parse(`")) {
    entryName = name;
    entrySrc = src;
    break;
  }
}

if (!entrySrc) {
  console.log("i18n patch: WARNING entry bundle with the English catalog not found, nothing to do");
  process.exit(0);
}

// --- 1. hardcoded display literals in the entry bundle ----------------------

const ui = readJson(UI_FILE, { props: {}, raw: {} });
const propMap = ui.props || {};
const rawMap = ui.raw || {};
const codeMap = ui.code || {};

let uiApplied = 0;
let uiMissing = 0;
const uiSkipped = [];
let patchedEntry = entrySrc;

for (const [en, ru] of Object.entries(propMap)) {
  const literal = JSON.stringify(en);
  const replacement = JSON.stringify(ru);
  let hits = 0;

  for (const prop of DISPLAY_PROPS) {
    const re = new RegExp(`(?<![A-Za-z0-9_$])${escapeRe(prop)}:\\s*(\\[)?${escapeRe(literal)}(?=[,}\\])])`, "g");
    patchedEntry = patchedEntry.replace(re, (_m, bracket) => {
      hits += 1;
      return `${prop}: ${bracket || ""}${replacement}`;
    });
  }

  if (hits > 0) uiApplied += 1;
  else uiMissing += 1;
}

// Whole-literal replacements for text embedded in compiled HTML templates
// (I("<a>Reveal")) and for fallback labels. Longer keys go first so that
// "<span>Unknown User" is handled before a bare "Unknown User".
for (const [en, ru] of Object.entries(rawMap).sort((a, b) => b[0].length - a[0].length)) {
  const literal = JSON.stringify(en);
  const parts = patchedEntry.split(literal);
  const hits = parts.length - 1;
  if (hits === 0) {
    uiSkipped.push(`${en} (raw, not found)`);
    continue;
  }
  patchedEntry = parts.join(JSON.stringify(ru));
  uiApplied += 1;
}

// Exact source fragments for text that is not a display prop and not a JSON
// literal: the member list names its sections in an object literal
// ({id:"default",name:"Online"}) and renders that name directly.
for (const [en, ru] of Object.entries(codeMap)) {
  const parts = patchedEntry.split(en);
  const hits = parts.length - 1;
  if (hits === 0) {
    uiSkipped.push(`${en} (code, not found)`);
    continue;
  }
  patchedEntry = parts.join(ru);
  uiApplied += 1;
}

// Duration and date formatting for non-dayjs paths use Intl.DurationFormat /
// Intl.DateTimeFormat with the locale stored in a signal. The client sets that
// signal to `zy.ENGLISH` even after switching the UI language, so call
// durations read "a minute" / "2 hours" in every non-English locale. Use the
// active locale instead.
const nqBad = "Qq(ed[t],e),Nq(zy.ENGLISH)}}function jq()";
if (patchedEntry.includes(nqBad)) {
  patchedEntry = patchedEntry.replace(nqBad, "Qq(ed[t],e),Nq(t)}}function jq()");
  uiApplied += 1;
} else {
  uiSkipped.push("Nq(zy.ENGLISH) in locale switch (code, not found)");
}

if (patchedEntry !== entrySrc) {
  fs.writeFileSync(path.join(assetsDir, entryName), patchedEntry);
}

// --- 1b. our own changelog -------------------------------------------------

// Settings -> "What's New" and the one-time popup after login fetch the latest
// changelog from a hardcoded upstream host, so they show stoat.chat release
// notes (or nothing, when that host is unreachable). Point the fetch at a file
// this container serves itself and drop web/changelog.json next to the app.
const CHANGELOG_UPSTREAM = "https://changelog.stoat.chat/v1/changelogs/latest";
const CHANGELOG_LOCAL = "/changelog.json";
let changelogApplied = false;

if (fs.existsSync(CHANGELOG_FILE)) {
  let changelog = null;
  try {
    changelog = JSON.parse(fs.readFileSync(CHANGELOG_FILE, "utf8"));
  } catch (err) {
    console.log(`i18n patch: WARNING ${CHANGELOG_FILE} is not valid JSON: ${err.message}`);
  }

  const valid =
    changelog &&
    ["id", "title", "markdown_content", "published_at"].every(
      (key) => typeof changelog[key] === "string" && changelog[key].length > 0,
    );

  if (valid) {
    // The client validates exactly these four fields before showing the modal.
    fs.writeFileSync(path.join(DIR, "changelog.json"), JSON.stringify(changelog));
    const literal = JSON.stringify(CHANGELOG_UPSTREAM);
    if (patchedEntry.includes(literal)) {
      patchedEntry = patchedEntry.split(literal).join(JSON.stringify(CHANGELOG_LOCAL));
      fs.writeFileSync(path.join(assetsDir, entryName), patchedEntry);
      changelogApplied = true;
    } else {
      console.log("i18n patch: WARNING upstream changelog URL not found in the entry bundle");
    }
  } else if (changelog) {
    console.log(
      `i18n patch: WARNING ${CHANGELOG_FILE} needs string fields id/title/markdown_content/published_at`,
    );
  }
}

// --- 2. merge the Russian catalog ------------------------------------------

// The entry maps `./catalogs/<locale>/messages.ts` to a chunk with a static
// import; resolve the chunk name from there so an image update is followed.
function localeChunkName(src) {
  const marker = `./catalogs/${LOCALE}/messages.ts":`;
  const at = src.indexOf(marker);
  if (at === -1) return null;
  const imp = src.indexOf('import("./', at);
  if (imp === -1) return null;
  const from = imp + 'import("./'.length;
  const to = src.indexOf('"', from);
  if (to === -1) return null;
  return src.slice(from, to);
}

const chunkName = localeChunkName(entrySrc);
if (!chunkName) {
  console.log(`i18n patch: WARNING no ${LOCALE} catalog chunk referenced from ${entryName}; catalog not patched`);
  process.exit(0);
}

const chunkFile = path.join(assetsDir, chunkName);
const chunkSrc = fs.readFileSync(chunkFile, "utf8");
const parseAt = chunkSrc.indexOf("JSON.parse(`");
if (parseAt === -1) {
  console.log(`i18n patch: WARNING ${chunkName} has no JSON.parse catalog; skipped`);
  process.exit(0);
}

const quote = parseAt + "JSON.parse(".length;
const { text, end } = decodeTemplate(chunkSrc, quote);
const catalog = JSON.parse(text);
const overrides = readJson(CATALOG_FILE, {});

let catalogApplied = 0;
const unknownIds = [];
for (const [id, value] of Object.entries(overrides)) {
  if (!(id in catalog)) {
    unknownIds.push(id);
    continue;
  }
  if (JSON.stringify(catalog[id]) === JSON.stringify(value)) continue;
  catalog[id] = value;
  catalogApplied += 1;
}

let catalogChanged = false;
if (catalogApplied > 0) {
  const rebuilt =
    chunkSrc.slice(0, quote + 1) + encodeTemplate(JSON.stringify(catalog)) + chunkSrc.slice(end);

  // Never write a catalog the client cannot parse.
  const checkAt = rebuilt.indexOf("JSON.parse(`");
  const check = JSON.parse(decodeTemplate(rebuilt, checkAt + "JSON.parse(".length).text);
  if (Object.keys(check).length !== Object.keys(catalog).length) {
    throw new Error("i18n patch: rebuilt catalog failed verification");
  }

  fs.writeFileSync(chunkFile, rebuilt);
  catalogChanged = true;
}

if (unknownIds.length) {
  console.log(`i18n patch: WARNING unknown catalog ids: ${unknownIds.join(", ")}`);
}
if (uiSkipped.length) {
  console.log(`i18n patch: WARNING ${uiSkipped.join("; ")}`);
}

// --- 3. cache busting ------------------------------------------------------

// A patched bundle keeps its build-time filename. Soundboard (which runs just
// before us) already appends its own tag to the entry bundle, so instead of
// replacing that tag we add ours to it: any upstream tag change still produces
// a new URL, and our own marker invalidates the copy the client cached before
// this patch existed.
const TOKEN = TAG;

function tagged(revision) {
  const base = !revision || revision === "null" ? "" : revision;
  return base.includes(`+${TOKEN}`) ? base : base ? `${base}+${TOKEN}` : TOKEN;
}

const swFile = path.join(DIR, "serviceWorker.js");
const htmlFile = path.join(DIR, "index.html");
const html = fs.readFileSync(htmlFile, "utf8");
let sw = fs.readFileSync(swFile, "utf8");
let swChanged = false;
let htmlChanged = false;
let bumped = 0;

// The entry bundle: rewrite its URL in the app shell and its precache entry.
let finalEntryTag = null;
if (patchedEntry !== entrySrc) {
  const htmlRe = new RegExp(`((?:src|href)="[./]*assets/${escapeRe(entryName)})(?:\\?v=([^"]*))?(")`, "g");
  const newHtml = html.replace(htmlRe, (_m, url, rev, close) => {
    htmlChanged = true;
    finalEntryTag = tagged(rev);
    return `${url}?v=${finalEntryTag}${close}`;
  });

  const swEntryRe = new RegExp(`"revision":(null|"[^"]*"),"url":"assets/${escapeRe(entryName)}(?:\\?[^"]*)?"`, "g");
  sw = sw.replace(swEntryRe, (_m, rev) => {
    bumped += 1;
    const value = tagged(rev && rev !== "null" ? rev.slice(1, -1) : "");
    return `"revision":"${value}","url":"assets/${entryName}?v=${value}"`;
  });

  if (htmlChanged) fs.writeFileSync(htmlFile, newHtml);
  swChanged = swChanged || bumped > 0;
}

// Every lazy chunk imports the entry bundle by its bare build-time name
// (`import { d as h } from "./index-<hash>.js"`). The page, however, loads the
// entry under `?v=<tag>`, and a different query string is a different module
// URL for the browser: it evaluates a second copy of the whole app. That copy
// dies on re-registering custom elements ("md-ripple has already been used"),
// which makes the dayjs locale import reject, and the client silently keeps
// en-gb dates and English Intl durations. Point those imports at the same URL
// the page uses.
let retagged = 0;
if (finalEntryTag) {
  for (const name of fs.readdirSync(assetsDir)) {
    if (!name.endsWith(".js") || name === entryName) continue;
    const file = path.join(assetsDir, name);
    const src = fs.readFileSync(file, "utf8");
    const specifiers = [`"./${entryName}"`, `'./${entryName}'`];
    if (!specifiers.some((s) => src.includes(s))) continue;
    let next = src;
    for (const spec of specifiers) {
      const quote = spec[0];
      next = next.split(spec).join(`${quote}./${entryName}?v=${finalEntryTag}${quote}`);
    }
    if (next !== src) {
      fs.writeFileSync(file, next);
      retagged += 1;
    }
  }
}

// The catalog chunk has no tag of its own; give it one.
if (catalogChanged) {
  let catalogBumps = 0;
  const re = new RegExp(
    `"revision":(null|"[^"]*"),"url":"assets/${escapeRe(chunkName)}(?:\\?[^"]*)?"`,
    "g",
  );
  sw = sw.replace(re, () => {
    catalogBumps += 1;
    return `"revision":"${TOKEN}","url":"assets/${chunkName}?v=${TOKEN}"`;
  });
  if (catalogBumps === 0) {
    console.log(`i18n patch: WARNING no service worker precache entry for ${chunkName}`);
  } else {
    bumped += catalogBumps;
    swChanged = true;
  }
}

// The app shell changed, so its own precache entry has to change as well.
if (htmlChanged) {
  sw = sw.replace(/"revision":(null|"[^"]*"),"url":"index\.html"/g, (_m, rev) => {
    const value = tagged(rev && rev !== "null" ? rev.slice(1, -1) : "");
    bumped += 1;
    return `"revision":"${value}","url":"index.html"`;
  });
}

if (swChanged) fs.writeFileSync(swFile, sw);

console.log(
  `i18n patch: ${entryName} ui strings=${uiApplied}` +
    (uiMissing ? ` (not found: ${uiMissing})` : "") +
    `; ${chunkName} catalog entries=${catalogApplied}` +
    `; changelog=${changelogApplied ? "local" : "upstream"}` +
    (retagged ? `; chunks retagged=${retagged}` : "") +
    (bumped ? `; service worker revisions bumped: ${bumped}` : ""),
);
