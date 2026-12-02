// Per-participant voice volume, local to this client only.
//
// The upstream client already stores per-user volume/mute in its Voice state
// store and RoomAudioManager applies that state to each RemoteAudioTrack. That
// works, but the only UI is a small slider inside the participant context menu,
// and `getUserVolume()` uses `value || 1`, so a slider at 0% reads back as 100%.
//
// This patch:
//   1. exposes the app State object as `window.__stoatState` (a tiny bundle
//      insertion in the patch runner below), so the panel and the upstream
//      context menu share exactly the same volume/mute state;
//   2. fixes the `0 || 1` getter bug for microphone and screen-share volume;
//   3. adds a floating 🎚 panel listing the people currently in the call, with
//      a volume slider and mute toggle per person.
//
// Nothing is sent to the server: volume and mute live in the client's local
// state (the same store the context menu uses), so only the person moving the
// slider hears the change.

const fs = require("fs");
const path = require("path");

const DIR = process.env.VOICE_VOLUME_WEB_DIR || "/app/dist_injected";
const TAG = "voice-volume-patch-1";
const MARK = "__stoatVoiceVolumePatch";

const SNIPPET = String.raw`(() => {
	if (window.__stoatVoiceVolumePatch) return;
	window.__stoatVoiceVolumePatch = true;

	var state = {
		access: false,
		panelOpen: false,
		stateRef: null,
		room: null,
		participants: [],
		rows: new Map(),
		userCache: new Map(),
	};

	var FALLBACK_KEY = 'stoatVoiceVolumesFallback';
	var fallback = loadFallback();

	function loadFallback() {
		try {
			var raw = localStorage.getItem(FALLBACK_KEY);
			var parsed = raw ? JSON.parse(raw) : {};
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch (e) {
			return {};
		}
	}

	function saveFallback() {
		try { localStorage.setItem(FALLBACK_KEY, JSON.stringify(fallback)); } catch (e) {}
	}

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

	function clamp(value, min, max) {
		value = Number(value);
		if (!isFinite(value)) value = 1;
		return Math.min(max, Math.max(min, value));
	}

	// The app creates one State object; the patch runner stores it on window.
	// Patch the two getters that treat 0 as falsy, and coerce the slider's
	// string values to numbers.
	function setupState() {
		var appState = window.__stoatState;
		if (!appState || !appState.voice) return null;
		var voice = appState.voice;
		if (!voice.__stoatVolumeFix) {
			voice.__stoatVolumeFix = true;
			voice.getUserVolume = function (userId) {
				var value = Number(voice.get().userVolumes[userId]);
				return isFinite(value) ? value : 1;
			};
			voice.setUserVolume = function (userId, volume) {
				voice.set('userVolumes', userId, clamp(volume, 0, 3));
			};
			voice.getScreenShareVolume = function (userId) {
				var value = Number(voice.get().screenShareVolumes[userId]);
				return isFinite(value) ? value : 1;
			};
			voice.setScreenShareVolume = function (userId, volume) {
				voice.set('screenShareVolumes', userId, clamp(volume, 0, 3));
			};
		}
		state.stateRef = appState;
		return appState;
	}

	function getRoom() {
		var room = window.__stoatRoom;
		if (!room) return null;
		if (String(room.state || '') !== 'connected') return null;
		return room;
	}

	function listPeople() {
		var room = getRoom();
		if (!room || !room.remoteParticipants) return [];
		var hidden = window.__stoatHiddenUserIds;
		var list = [];
		room.remoteParticipants.forEach(function (participant) {
			if (!participant || !participant.identity) return;
			if (hidden && hidden.has(participant.identity)) return;
			list.push({
				id: participant.identity,
				name: participant.name || participant.identity,
				participant: participant,
			});
		});
		list.sort(function (a, b) {
			return String(a.name).localeCompare(String(b.name), 'ru');
		});
		return list;
	}

	function userInfo(id) {
		var cached = state.userCache.get(id);
		if (cached) return cached;
		var entry = { loading: true, name: '', avatar: '' };
		state.userCache.set(id, entry);
		var token = getToken();
		if (!token) return entry;
		fetch('/api/users/' + encodeURIComponent(id), {
			headers: { 'X-Session-Token': token },
		}).then(function (response) {
			if (!response.ok) throw new Error('HTTP ' + response.status);
			return response.json();
		}).then(function (user) {
			var avatar = '';
			if (user && user.avatar && user.avatar._id) {
				avatar = '/autumn/' + user.avatar.tag + '/' + user.avatar._id;
			} else {
				avatar = '/api/users/' + encodeURIComponent(id) + '/default_avatar';
			}
			state.userCache.set(id, {
				loading: false,
				name: user.display_name || user.username || id,
				avatar: avatar,
			});
			render();
		}).catch(function () {
			state.userCache.set(id, { loading: false, name: '', avatar: '/api/users/' + encodeURIComponent(id) + '/default_avatar' });
			render();
		});
		return entry;
	}

	function volumeOf(id) {
		var appState = state.stateRef;
		if (appState && appState.voice) {
			return clamp(appState.voice.getUserVolume(id), 0, 3);
		}
		var value = fallback[id];
		if (value && typeof value === 'object') return clamp(value.volume, 0, 3);
		return typeof value === 'number' ? clamp(value, 0, 3) : 1;
	}

	function mutedOf(id) {
		var appState = state.stateRef;
		if (appState && appState.voice) return !!appState.voice.getUserMuted(id);
		return !!(fallback[id] && fallback[id].muted);
	}

	function setVolume(id, volume) {
		var appState = state.stateRef;
		volume = clamp(volume, 0, 3);
		if (appState && appState.voice) {
			appState.voice.setUserVolume(id, volume);
			return;
		}
		if (typeof fallback[id] !== 'object') fallback[id] = { volume: volume, muted: false };
		else fallback[id].volume = volume;
		saveFallback();
		applyFallback();
	}

	function setMuted(id, muted) {
		var appState = state.stateRef;
		if (appState && appState.voice) {
			appState.voice.setUserMuted(id, !!muted);
			return;
		}
		if (typeof fallback[id] !== 'object') fallback[id] = { volume: 1, muted: !!muted };
		else fallback[id].muted = !!muted;
		saveFallback();
		applyFallback();
	}

	// Fallback used only if the state exposure anchor ever stops matching.
	function applyFallback() {
		if (state.stateRef) return;
		var room = getRoom();
		if (!room) return;
		room.remoteParticipants.forEach(function (participant) {
			var volume = volumeOf(participant.identity);
			var muted = mutedOf(participant.identity);
			if (!participant.trackPublications) return;
			participant.trackPublications.forEach(function (publication) {
				var track = publication.track;
				if (!track || String(track.kind) !== 'audio') return;
				if (typeof track.setVolume === 'function') track.setVolume(volume);
				(track.attachedElements || []).forEach(function (element) {
					try {
						element.volume = Math.min(1, volume);
						element.muted = muted;
					} catch (e) {}
				});
			});
		});
	}

	var STYLE = [
		':host{all:initial}',
		'*{box-sizing:border-box}',
		'.wrap{position:fixed;right:120px;bottom:76px;z-index:2147483002;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:13px;color:#eee;display:flex;flex-direction:column;align-items:flex-end;gap:8px}',
		'.fab{width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;font-size:20px;line-height:1;color:#fff;background:linear-gradient(145deg,#6d5bd0,#9a6cff);box-shadow:0 6px 18px rgba(0,0,0,.45);transition:transform .12s ease,filter .12s ease}',
		'.fab:hover{transform:translateY(-1px);filter:brightness(1.08)}',
		'.fab:active{transform:translateY(0)}',
		'.panel{width:min(390px,calc(100vw - 24px));max-height:74vh;overflow:auto;border-radius:12px;background:rgba(24,24,29,.97);border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 48px rgba(0,0,0,.55);padding:12px}',
		'.panel[hidden]{display:none}',
		'.head{display:flex;align-items:center;gap:6px;margin-bottom:6px}',
		'.title{font-weight:600;font-size:13px;letter-spacing:.2px}',
		'.ver{font-size:9px;opacity:.38;letter-spacing:.4px}',
		'.spacer{flex:1}',
		'.icon{width:24px;height:24px;border-radius:6px;border:0;background:rgba(255,255,255,.07);color:#ddd;cursor:pointer;font-size:13px;line-height:1}',
		'.icon:hover{background:rgba(255,255,255,.15)}',
		'.note{margin:0 0 9px;font-size:10px;line-height:1.4;opacity:.65}',
		'.list{display:flex;flex-direction:column;gap:7px}',
		'.row{display:grid;grid-template-columns:28px minmax(0,1fr) 28px;gap:7px;align-items:center;padding:8px;border-radius:9px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07)}',
		'.avatar{width:28px;height:28px;border-radius:50%;object-fit:cover;background:#2a2a33}',
		'.identity{min-width:0}',
		'.name{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
		'.sub{font-size:9px;opacity:.55;margin-top:1px}',
		'.mute{width:28px;height:28px;border-radius:7px;border:0;cursor:pointer;font-size:14px;line-height:1;background:rgba(255,255,255,.07);color:#eee}',
		'.mute:hover{background:rgba(255,255,255,.15)}',
		'.mute.on{background:rgba(255,92,108,.2);color:#ffb3b3}',
		'.slider-row{grid-column:1 / -1;display:flex;align-items:center;gap:7px;margin-top:1px}',
		'.slider{flex:1;min-width:0;height:20px;margin:0;padding:0;border:0;background:transparent;accent-color:#9a6cff;cursor:pointer}',
		'.out{flex:none;min-width:38px;text-align:right;font-size:10px;font-variant-numeric:tabular-nums;opacity:.8}',
		'.reset{flex:none;width:22px;height:22px;border-radius:6px;border:0;cursor:pointer;font-size:11px;line-height:1;color:#ccc;background:rgba(255,255,255,.06)}',
		'.reset:hover{background:rgba(255,255,255,.15)}',
		'.empty{padding:14px 4px;text-align:center;font-size:11px;opacity:.6;line-height:1.4}',
		'.status{min-height:15px;margin-top:8px;font-size:10px;opacity:.7;line-height:1.3}',
		'.status.err{color:#ff9c9c;opacity:1}',
	].join('');

	var host = document.createElement('div');
	host.id = 'stoat-voice-volume';
	host.style.display = 'none';
	var root = host.attachShadow({ mode: 'open' });
	root.innerHTML =
		'<style>' + STYLE + '</style>' +
		'<div class="wrap">' +
		'<div class="panel" hidden>' +
		'<div class="head"><span class="title">Громкость участников</span><span class="ver">v1</span><span class="spacer"></span>' +
		'<button class="icon refresh" type="button" title="Обновить">↻</button>' +
		'<button class="icon close" type="button" title="Закрыть">✕</button></div>' +
		'<div class="note">Меняется только у вас. Остальные участники не слышат разницу.</div>' +
		'<div class="list"></div>' +
		'<div class="empty">В голосовом канале пока никого нет.</div>' +
		'<div class="status"></div>' +
		'</div>' +
		'<button class="fab" type="button" title="Громкость участников">🎚</button>' +
		'</div>';

	var els = {
		panel: root.querySelector('.panel'),
		fab: root.querySelector('.fab'),
		refresh: root.querySelector('.refresh'),
		close: root.querySelector('.close'),
		list: root.querySelector('.list'),
		empty: root.querySelector('.empty'),
		status: root.querySelector('.status'),
	};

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

	function formatVolume(volume) {
		return Math.round(volume * 100) + '%';
	}

	function createRow(person) {
		var row = document.createElement('div');
		row.className = 'row';
		row.dataset.userId = person.id;

		var avatar = document.createElement('img');
		avatar.className = 'avatar';
		avatar.alt = '';
		avatar.src = '/api/users/' + encodeURIComponent(person.id) + '/default_avatar';
		avatar.addEventListener('error', function () {
			avatar.style.visibility = 'hidden';
		});

		var identity = document.createElement('div');
		identity.className = 'identity';
		var name = document.createElement('div');
		name.className = 'name';
		name.textContent = person.name;
		var sub = document.createElement('div');
		sub.className = 'sub';
		sub.textContent = 'Микрофон';
		identity.appendChild(name);
		identity.appendChild(sub);

		var mute = document.createElement('button');
		mute.className = 'mute';
		mute.type = 'button';

		var sliderRow = document.createElement('div');
		sliderRow.className = 'slider-row';
		var slider = document.createElement('input');
		slider.className = 'slider';
		slider.type = 'range';
		slider.min = '0';
		slider.max = '300';
		slider.step = '10';
		slider.value = '100';
		var out = document.createElement('output');
		out.className = 'out';
		out.textContent = '100%';
		var reset = document.createElement('button');
		reset.className = 'reset';
		reset.type = 'button';
		reset.title = 'Сбросить на 100%';
		reset.textContent = '↺';
		sliderRow.appendChild(slider);
		sliderRow.appendChild(out);
		sliderRow.appendChild(reset);

		row.appendChild(avatar);
		row.appendChild(identity);
		row.appendChild(mute);
		row.appendChild(sliderRow);

		var entry = {
			id: person.id,
			row: row,
			avatar: avatar,
			name: name,
			sub: sub,
			mute: mute,
			slider: slider,
			out: out,
			reset: reset,
			dragging: false,
		};

		slider.addEventListener('pointerdown', function () { entry.dragging = true; });
		slider.addEventListener('pointerup', function () { entry.dragging = false; });
		slider.addEventListener('blur', function () { entry.dragging = false; });
		slider.addEventListener('input', function () {
			var volume = clamp(Number(slider.value) / 100, 0, 3);
			out.textContent = formatVolume(volume);
			setVolume(entry.id, volume);
			updateMuteButton(entry, mutedOf(entry.id));
		});
		mute.addEventListener('click', function () {
			setMuted(entry.id, !mutedOf(entry.id));
			updateMuteButton(entry, mutedOf(entry.id));
		});
		reset.addEventListener('click', function () {
			setVolume(entry.id, 1);
			setMuted(entry.id, false);
			updateRow(entry, true);
		});

		state.rows.set(entry.id, entry);
		return entry;
	}

	function updateMuteButton(entry, muted) {
		entry.mute.textContent = muted ? '🔇' : '🔊';
		entry.mute.title = muted ? 'Включить звук' : 'Заглушить у себя';
		entry.mute.classList.toggle('on', muted);
	}

	function updateRow(entry, force) {
		var volume = volumeOf(entry.id);
		var muted = mutedOf(entry.id);
		var info = state.userCache.get(entry.id);
		if (info && info.name) entry.name.textContent = info.name;
		if (info && info.avatar) entry.avatar.src = info.avatar;
		updateMuteButton(entry, muted);
		var rootNode = entry.slider.getRootNode ? entry.slider.getRootNode() : document;
		var focused = rootNode && rootNode.activeElement === entry.slider;
		if (force || (!entry.dragging && !focused)) {
			entry.slider.value = String(Math.round(volume * 100));
			entry.out.textContent = formatVolume(volume);
		}
	}

	function render() {
		var people = state.participants;
		var ids = new Set(people.map(function (person) { return person.id; }));
		state.rows.forEach(function (entry, id) {
			if (!ids.has(id)) {
				entry.row.remove();
				state.rows.delete(id);
			}
		});
		people.forEach(function (person) {
			var entry = state.rows.get(person.id);
			if (!entry) {
				entry = createRow(person);
				els.list.appendChild(entry.row);
			}
			entry.row.hidden = false;
			updateRow(entry);
		});
		els.empty.style.display = people.length ? 'none' : 'block';
	}

	function tick() {
		setupState();
		var room = getRoom();
		var people = listPeople();
		state.participants = people;
		// Show the button for the whole call, even before anyone else joins, so
		// the panel is discoverable. It is hidden outside a voice call.
		var visible = !!room;
		if (els.panel.hidden) host.style.display = visible ? '' : 'none';
		else host.style.display = '';
		if (!visible && !els.panel.hidden) {
			setStatus('Вы не в голосовом канале');
		} else if (visible && !people.length && !els.panel.hidden) {
			setStatus('В канале пока нет других участников');
		} else if (visible && !els.panel.hidden) {
			setStatus('');
		}
		if (visible) {
			people.forEach(function (person) {
				userInfo(person.id);
			});
		}
		if (!els.panel.hidden) render();
		if (!state.stateRef) applyFallback();
	}

	function open() {
		els.panel.hidden = false;
		host.style.display = '';
		state.panelOpen = true;
		tick();
	}

	function close() {
		els.panel.hidden = true;
		state.panelOpen = false;
		if (!getRoom()) host.style.display = 'none';
	}

	els.fab.addEventListener('click', function () {
		if (els.panel.hidden) open(); else close();
	});
	els.close.addEventListener('click', close);
	els.refresh.addEventListener('click', function () {
		tick();
		setStatus('Обновлено');
	});

	function mount() {
		if (!document.body) {
			setTimeout(mount, 200);
			return;
		}
		if (!document.getElementById('stoat-voice-volume')) document.body.appendChild(host);
		setupState();
		tick();
		setInterval(tick, 1000);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', mount);
	} else {
		mount();
	}
})();`;

// ---------------------------------------------------------------- bundle pass

const htmlFile = path.join(DIR, "index.html");
const swFile = path.join(DIR, "serviceWorker.js");
const assetsDir = path.join(DIR, "assets");

const html = fs.readFileSync(htmlFile, "utf8");
const entryMatch = html.match(/assets\/(index-[^"?]+\.js)/);
if (!entryMatch) {
  console.log("voice volume patch: WARNING entry bundle is not referenced from index.html");
  process.exit(0);
}

const entryName = entryMatch[1];
const entryFile = path.join(assetsDir, entryName);
let source = fs.readFileSync(entryFile, "utf8");
let changed = false;

if (!source.includes(MARK)) {
  source = SNIPPET + "\n" + source;
  changed = true;
}

// Expose the single State instance. Anchor on the StateContext constructor:
//   const e=new _Oe,[n,r]=ne(!1);return an(async()=>{try{await e.hydrate(!0)
if (!source.includes("globalThis.__stoatState=")) {
  const stateRe =
    /const ([A-Za-z_$][\w$]*)=new ([A-Za-z_$][\w$]*),(\[[^\]]+\]=ne\(!1\);return an\(async\(\)=>\{try\{await \1\.hydrate\(!0\))/;
  const stateMatch = source.match(stateRe);
  if (stateMatch) {
    const original = stateMatch[0];
    source = source.replace(
      original,
      original.replace(
        `const ${stateMatch[1]}=new ${stateMatch[2]},`,
        `const ${stateMatch[1]}=globalThis.__stoatState=new ${stateMatch[2]},`,
      ),
    );
    changed = true;
  } else {
    console.log("voice volume patch: WARNING State constructor anchor not found; using fallback audio controls");
  }
}

// The soundboard patch already exposes the live Room; keep this patch usable
// if that one is disabled.
if (!source.includes("globalThis.__stoatRoom=this")) {
  const roomAnchor = "this.remoteParticipants=new Map,";
  if (source.includes(roomAnchor)) {
    source = source.replace(roomAnchor, `${roomAnchor}globalThis.__stoatRoom=this,`);
    changed = true;
  } else {
    console.log("voice volume patch: WARNING Room constructor anchor not found");
  }
}

if (changed) fs.writeFileSync(entryFile, source);

function tagged(revision) {
  const base = !revision || revision === "null" ? "" : revision;
  return base.split("+").includes(TAG) ? base : base ? `${base}+${TAG}` : TAG;
}

const sw = fs.readFileSync(swFile, "utf8");
const escaped = entryName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const swEntryRe = new RegExp(
  `"revision":(null|"[^"]*"),"url":"assets/${escaped}(?:\\?[^"]*)?"`,
  "g",
);

let bumped = 0;
const nextSw = sw.replace(swEntryRe, (_m, revision) => {
  bumped += 1;
  const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
  return `"revision":"${value}","url":"assets/${entryName}?v=${value}"`;
});

if (bumped > 0) {
  fs.writeFileSync(swFile, nextSw);
} else {
  console.log("voice volume patch: WARNING no matching service worker entry");
}

console.log(
  `voice volume patch: ${entryName}; marker=${changed}; service worker revisions bumped: ${bumped}`,
);
