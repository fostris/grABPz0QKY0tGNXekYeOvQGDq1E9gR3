// Adds an in-client soundboard: a small floating button near the bottom of the
// member list that opens a panel with the server's sounds.
//
// Same idea as status-patch.js: the web build is a static bundle, so this pass
// prepends a self-contained IIFE to the app bundle on every container start.
// The UI lives in a shadow root, so client styles and ours cannot leak into
// each other. Data comes from the soundboard service (same origin):
//   GET  /soundboard/api/config            sounds + defaults + master volume
//   GET  /soundboard/api/channels  (auth)  channels the user may play into
//   GET  /soundboard/api/voice     (auth)  channel the user is sitting in
//   GET  /soundboard/api/status    (auth)  which channels are playing
//   GET  /soundboard/api/preview   (auth)  converted WAV for the editor
//   GET  /soundboard/api/events/ticket (auth)  short-lived stream ticket
//   GET  /soundboard/api/events?ticket=…   SSE: live sound list updates
//   POST /soundboard/api/play      (auth)  { channelId, soundId }
//   POST /soundboard/api/sounds    (auth)  raw file + X-Filename
//   POST /soundboard/api/settings  (auth)  { volume }
// The session token is the one the client already keeps in localStorage.auth.
//
// The bot publishes audio without joining the voice channel, so Stoat has no
// voice state for it. The client, however, lists LiveKit participants in the
// sidebar preview while you are in a call; the bundle pass below filters that
// bot out of placeholder (camera) track lists. Its real audio track is kept,
// which is how the sounds are heard.

const fs = require("fs");
const path = require("path");

const DIR = process.env.SOUNDBOARD_WEB_DIR || "/app/dist_injected";
const TAG = "soundboard-patch-17";
const MARK = "__stoatSoundboardPatch";
const BOT_ID = process.env.SOUNDBOARD_BOT_USER_ID || "01M8HHWR1FNAY1REAYEHNFRXK6";

const SNIPPET = String.raw`(() => {
	if (window.__stoatSoundboardPatch) return;
	window.__stoatSoundboardPatch = true;

	var BASE = '/soundboard';
	var BOT_ID = '__SOUNDBOARD_BOT_ID__';

	if (!window.__stoatHiddenUserIds) window.__stoatHiddenUserIds = new Set();
	if (BOT_ID) window.__stoatHiddenUserIds.add(BOT_ID);

	var state = {
		loaded: false,
		loading: false,
		config: null,
		channels: [],
		voiceChannelId: null,
		timer: null,
		events: null,
		uploading: false,
		editing: false,
		editingSound: null,
		deleteArmed: false,
		deleteTimer: null,
	};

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

	// The login screen is served from the same URL and gets this patch too, so
	// the soundboard must stay out of sight until there is a session. It also
	// hides itself when the server rejects the token (expired session); a new
	// login changes the token and brings the button back.
	var authToken = null;
	var authBlocked = false;
	var authTimer = null;
	var authVisible = null;

	function isAuthorized() {
		return !!getToken() && !authBlocked;
	}

	function syncAuth() {
		var token = getToken();
		if (token !== authToken) {
			authToken = token;
			authBlocked = false;
			state.loaded = false;
			closeEvents();
		}
		var visible = isAuthorized();
		if (visible === authVisible) return;
		authVisible = visible;
		host.style.display = visible ? '' : 'none';
		if (!visible) {
			closeEvents();
			close();
		} else {
			connectEvents();
		}
	}

	// A stored token can be expired while the client still shows its login
	// screen, so ask the server once whether the session is accepted. Only a
	// 401 hides the button: a network error must not.
	function checkSession() {
		var token = getToken();
		if (!token) {
			syncAuth();
			return;
		}
		fetch(BASE + '/api/channels', { headers: { 'X-Session-Token': token } })
			.then(function (res) {
				if (res.status === 401 && getToken() === token) {
					authBlocked = true;
					syncAuth();
				}
			})
			.catch(function () {});
	}

	function api(pathname, opts) {
		opts = opts || {};
		var headers = {};
		if (opts.auth) headers['X-Session-Token'] = getToken();
		if (opts.headers) for (var key in opts.headers) headers[key] = opts.headers[key];
		if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
		return fetch(BASE + pathname, {
			method: opts.method || 'GET',
			headers: headers,
			body: opts.raw !== undefined ? opts.raw : opts.body === undefined ? undefined : JSON.stringify(opts.body),
		}).then(function (res) {
			return res.json().catch(function () { return {}; }).then(function (data) {
				if (!res.ok) {
					var err = new Error((data && data.error) || ('Ошибка ' + res.status));
					err.status = res.status;
					throw err;
				}
				return data;
			});
		});
	}

	var STYLE = [
		':host{all:initial}',
		'*{box-sizing:border-box}',
		'.wrap{position:fixed;right:12px;bottom:76px;z-index:2147483000;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:13px;color:#eee;display:flex;flex-direction:column;align-items:flex-end;gap:8px}',
		'.fab{width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;font-size:20px;line-height:1;color:#fff;background:linear-gradient(145deg,#5865f2,#7b4dff);box-shadow:0 6px 18px rgba(0,0,0,.45);transition:transform .12s ease,filter .12s ease}',
		'.fab:hover{transform:translateY(-1px);filter:brightness(1.08)}',
		'.fab:active{transform:translateY(0)}',
		'.panel{width:320px;max-height:62vh;overflow:auto;border-radius:12px;background:rgba(24,24,29,.97);border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 48px rgba(0,0,0,.55);padding:10px}',
		'.panel[hidden]{display:none}',
		'.head{display:flex;align-items:center;gap:6px;margin-bottom:8px}',
		'.title{font-weight:600;font-size:13px;letter-spacing:.2px}',
		'.ver{font-size:9px;opacity:.38;letter-spacing:.4px}',
		'.spacer{flex:1}',
		'.icon{width:24px;height:24px;border-radius:6px;border:0;background:rgba(255,255,255,.07);color:#ddd;cursor:pointer;font-size:13px;line-height:1}',
		'.icon:hover{background:rgba(255,255,255,.15)}',
		'.icon.active{background:#5865f2;color:#fff}',
		'.icon.busy{color:#9aa6ff}',
		'.emoji-row{display:flex;gap:6px;margin-top:3px}',
		'.modal-card .emoji-row input{width:auto;flex:1;min-width:0;margin-top:0}',
		'.m-emoji-pick{flex:0 0 auto;width:36px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:#15151a;color:#eee;cursor:pointer;font-size:16px;line-height:1}',
		'.m-emoji-pick:hover{background:#23232b}',
		'.emoji-pop{display:grid;grid-template-columns:repeat(8,1fr);gap:2px;max-height:148px;overflow:auto;margin:-1px 0 8px;padding:6px;border-radius:8px;background:#15151a;border:1px solid rgba(255,255,255,.12)}',
		'.emoji-pop[hidden]{display:none}',
		'.emoji-pop button{border:0;background:transparent;color:#eee;cursor:pointer;font-size:16px;line-height:1;padding:4px;border-radius:6px}',
		'.emoji-pop button:hover{background:rgba(255,255,255,.14)}',
		'.note{display:none;margin:0 0 8px;padding:7px 8px;border-radius:8px;font-size:11px;line-height:1.35;color:#ffd7a3;background:rgba(255,184,92,.09);border:1px solid rgba(255,184,92,.28)}',
		'.note.show{display:block}',
		'.master{display:flex;align-items:center;gap:6px;margin:0 0 8px;padding:0 2px;font-size:11px;color:#eee}',
		'.master-label{flex:none;opacity:.7}',
		'.master-vol{flex:1;min-width:0;height:20px;margin:0;padding:0;border:0;background:transparent;accent-color:#5865f2;cursor:pointer}',
		'.master-out{flex:none;min-width:32px;text-align:right;font-variant-numeric:tabular-nums;opacity:.9}',
		'.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}',
		'.sound{display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 4px;border:0;border-radius:8px;background:rgba(255,255,255,.06);color:#eee;cursor:pointer;font:inherit;text-align:center;transition:background .12s ease}',
		'.sound:hover{background:rgba(255,255,255,.15)}',
		'.sound:disabled{opacity:.5;cursor:wait}',
		'.sound.blocked{opacity:.45}',
		'.sound.blocked:hover{background:rgba(255,255,255,.12)}',
		'.sound .e{font-size:18px;line-height:1.1}',
		'.sound .n{font-size:10px;line-height:1.15;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85}',
		'.panel.editing .sound{outline:1px dashed rgba(255,255,255,.3);outline-offset:-1px}',
		'.panel.editing .sound .n::after{content:" ✎";opacity:.7}',
		'.status{min-height:15px;margin-top:8px;font-size:11px;opacity:.72;line-height:1.3}',
		'.status.err{color:#ff9c9c;opacity:1}',
		'.status.ok{color:#8fe3a8;opacity:1}',
		'.empty{padding:12px 4px;font-size:12px;opacity:.7;line-height:1.4}',
		'.modal{position:fixed;inset:0;z-index:2147483001;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55)}',
		'.modal[hidden]{display:none}',
		'.modal-card{width:280px;border-radius:12px;background:#1c1c22;border:1px solid rgba(255,255,255,.12);box-shadow:0 20px 60px rgba(0,0,0,.6);padding:14px;font-size:12px}',
		'.modal-title{font-weight:600;font-size:13px;margin-bottom:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.modal-card label{display:block;margin-bottom:8px;opacity:.8}',
		'.modal-card input{display:block;width:100%;margin-top:3px;padding:7px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:#15151a;color:#eee;font:inherit;font-size:12px;outline:none}',
		'.modal-card input:focus{border-color:#5865f2}',
		'.modal-card .vol{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;opacity:.8}',
		'.modal-card .vol output{color:#eee;font-variant-numeric:tabular-nums}',
		'.modal-card input[type=range]{margin-top:0;padding:0;border:0;background:transparent;accent-color:#5865f2;height:24px;cursor:pointer}',
		'.modal-actions{display:flex;align-items:center;gap:6px;margin-top:12px}',
		'.modal-actions .spacer{flex:1}',
		'.modal-actions button{padding:6px 10px;border-radius:8px;border:0;cursor:pointer;font:inherit;font-size:12px;background:rgba(255,255,255,.1);color:#eee}',
		'.modal-actions button:hover{background:rgba(255,255,255,.18)}',
		'.modal-actions .m-save{background:#5865f2}',
		'.modal-actions .m-save:hover{background:#6b77ff}',
		'.modal-actions .m-delete{background:rgba(255,92,108,.16);color:#ff9c9c}',
		'.modal-actions .m-delete.armed{background:#c8323f;color:#fff}',
		'.modal-actions .m-delete[hidden]{display:none}',
	].join('');

	var host = document.createElement('div');
	host.id = 'stoat-soundboard';
	// Hidden until mount() confirms a session; avoids a flash of the button on
	// the login screen.
	host.style.display = 'none';
	var root = host.attachShadow({ mode: 'open' });
	root.innerHTML =
		'<style>' + STYLE + '</style>' +
		'<div class="wrap">' +
		'<div class="panel" hidden>' +
		'<div class="head"><span class="title">Саундборд</span><span class="ver">v17</span><span class="spacer"></span>' +
		'<button class="icon edit" title="Редактировать звуки">✎</button>' +
		'<button class="icon up" title="Добавить звук">＋</button>' +
		'<button class="icon refresh" title="Обновить">↻</button>' +
		'<button class="icon close" title="Закрыть">✕</button></div>' +
		'<div class="master"><span class="master-label">Общая громкость</span>' +
		'<input class="master-vol" type="range" min="0" max="100" step="5" value="100">' +
		'<output class="master-out">100%</output></div>' +
		'<div class="note"></div>' +
		'<div class="grid"></div>' +
		'<div class="status"></div>' +
		'<input class="file" type="file" accept="audio/*,.ogg,.oga,.mp3,.wav,.flac,.m4a,.opus,.aac,.webm" hidden>' +
		'</div>' +
		'<div class="modal" hidden><div class="modal-card">' +
		'<div class="modal-title"></div>' +
		'<label>Название<input class="m-name" maxlength="60" placeholder="Как называется звук"></label>' +
		'<label>Смайлик<div class="emoji-row"><input class="m-emoji" maxlength="16" placeholder="🔊"><button class="m-emoji-pick" type="button" title="Выбрать смайлик">🙂</button></div></label>' +
		'<div class="emoji-pop" hidden></div>' +
		'<div class="vol"><span>Громкость</span><output class="m-vol-out">100%</output></div>' +
		'<input class="m-vol" type="range" min="0" max="100" step="5" value="100">' +
		'<div class="modal-actions">' +
		'<button class="m-delete" type="button">Удалить</button>' +
		'<button class="m-preview" type="button">▶ Прослушать</button>' +
		'<span class="spacer"></span>' +
		'<button class="m-cancel" type="button">Отмена</button>' +
		'<button class="m-save" type="button">Сохранить</button>' +
		'</div></div></div>' +
		'<button class="fab" title="Саундборд">🎵</button>' +
		'</div>';

	var els = {
		panel: root.querySelector('.panel'),
		fab: root.querySelector('.fab'),
		master: root.querySelector('.master-vol'),
		masterOut: root.querySelector('.master-out'),
		note: root.querySelector('.note'),
		grid: root.querySelector('.grid'),
		status: root.querySelector('.status'),
		refresh: root.querySelector('.refresh'),
		close: root.querySelector('.close'),
		up: root.querySelector('.up'),
		edit: root.querySelector('.edit'),
		file: root.querySelector('.file'),
		modal: root.querySelector('.modal'),
		modalTitle: root.querySelector('.modal-title'),
		mName: root.querySelector('.m-name'),
		mEmoji: root.querySelector('.m-emoji'),
		mEmojiPick: root.querySelector('.m-emoji-pick'),
		emojiPop: root.querySelector('.emoji-pop'),
		mVol: root.querySelector('.m-vol'),
		mVolOut: root.querySelector('.m-vol-out'),
		mPreview: root.querySelector('.m-preview'),
		mDelete: root.querySelector('.m-delete'),
		mCancel: root.querySelector('.m-cancel'),
		mSave: root.querySelector('.m-save'),
	};

	// Stoat's global keyboard handler sends keystrokes that are not in its own
	// composer into the chat. Events from the panel cross the shadow root with
	// the host as their target, so the client mistakes them for chat input.
	// Keep keyboard events inside the widget and handle Escape here.
	['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'paste'].forEach(function (type) {
		host.addEventListener(type, function (event) {
			event.stopPropagation();
		}, false);
	});
	host.addEventListener('keydown', function (event) {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		if (!els.modal.hidden) closeEditor();
		else if (!els.panel.hidden) close();
	}, false);

	function setStatus(text, kind) {
		els.status.textContent = text || '';
		els.status.className = 'status' + (kind ? ' ' + kind : '');
	}

	// One slider for every sound; the per-sound slider in the editor is
	// relative to it.
	function masterValue() {
		var value = Number(els.master.value);
		return isFinite(value) ? value : 100;
	}

	function renderMaster() {
		els.masterOut.textContent = masterValue() + '%';
	}

	function applyMaster(volume, force) {
		if (typeof volume !== 'number' || !isFinite(volume)) return;
		if (state.config) state.config.masterVolume = volume;
		if (force || document.activeElement !== els.master) {
			els.master.value = String(volume);
		}
		renderMaster();
	}

	function saveMaster() {
		var volume = masterValue();
		var shown = volume;
		els.master.disabled = true;
		api('/api/settings', { method: 'POST', auth: true, body: { volume: volume } }).then(function (data) {
			if (data && data.sounds) applySounds(data.sounds);
			if (data && typeof data.masterVolume === 'number') shown = data.masterVolume;
			applyMaster(shown, true);
		}).catch(function (err) {
			setStatus(err.status === 401 ? 'Войдите в Stoat заново' : (err.message || 'Не получилось'), 'err');
		}).then(function () {
			els.master.disabled = false;
		});
	}

	function ownChannel() {
		if (!state.voiceChannelId) return '';
		var found = state.channels.filter(function (c) { return c.id === state.voiceChannelId; })[0];
		return found ? found.id : '';
	}

	function canPlay() {
		return !!ownChannel();
	}

	function renderNote() {
		if (!state.voiceChannelId) {
			els.note.className = 'note show';
			els.note.textContent = 'Зайдите в голосовой канал, чтобы включать звуки. Добавлять новые можно и без этого.';
			return;
		}
		if (!canPlay()) {
			els.note.className = 'note show';
			els.note.textContent = 'Вы в голосовом канале другого сервера — здесь играть нельзя.';
			return;
		}
		els.note.className = 'note';
		els.note.textContent = '';
	}

	function renderSounds() {
		els.grid.innerHTML = '';
		var sounds = (state.config && state.config.sounds) || [];
		var playable = canPlay();
		els.panel.classList.toggle('editing', state.editing);
		els.edit.classList.toggle('active', state.editing);
		if (!sounds.length) {
			var empty = document.createElement('div');
			empty.className = 'empty';
			empty.textContent = 'Звуков пока нет. Добавьте файл кнопкой ＋.';
			els.grid.appendChild(empty);
			return;
		}
		sounds.forEach(function (sound) {
			var btn = document.createElement('button');
			btn.className = 'sound' + (playable ? '' : ' blocked');
			btn.type = 'button';
			btn.title = state.editing
				? 'Изменить: ' + sound.name
				: playable ? sound.name : 'Зайдите в голосовой канал (ПКМ — изменить)';
			var emoji = document.createElement('span');
			emoji.className = 'e';
			emoji.textContent = sound.emoji || '🔊';
			var name = document.createElement('span');
			name.className = 'n';
			name.textContent = sound.name;
			btn.appendChild(emoji);
			btn.appendChild(name);
			btn.addEventListener('click', function () {
				if (state.editing) openEditor(sound); else playSound(sound, btn);
			});
			btn.addEventListener('contextmenu', function (event) {
				event.preventDefault();
				openEditor(sound);
			});
			els.grid.appendChild(btn);
		});
	}

	function applySounds(list) {
		if (state.config && list) {
			state.config.sounds = list;
			renderSounds();
		}
	}

	// A compact emoji table: enough everyday reactions without pulling in the
	// client's own picker (which lives in React and is not reachable from here).
	var EMOJI = (
		'😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 ' +
		'🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 ' +
		'🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 ' +
		'😈 👿 💀 💩 🤡 👹 👻 👽 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾 ' +
		'❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ' +
		'🔥 💯 ⭐ 🌟 ✨ ⚡ 💥 💫 🎉 🎊 🎈 🎁 🎵 🎶 🔊 🔔 📢 📣 💬 💭 ' +
		'👋 🤚 🖐️ ✋ 🖖 👌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 💪 🧠 👀 🫡 🫠 ' +
		'✅ ❌ ❗ ❓ ⚠️ 🚫 💤 💢 💨 ⏳'
	).split(' ');

	function buildEmojiPop() {
		els.emojiPop.innerHTML = '';
		for (var i = 0; i < EMOJI.length; i += 1) {
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.textContent = EMOJI[i];
			btn.title = EMOJI[i];
			btn.addEventListener('click', (function (emoji) {
				return function () {
					els.mEmoji.value = emoji;
					els.emojiPop.hidden = true;
					els.mEmoji.focus();
				};
			})(EMOJI[i]));
			els.emojiPop.appendChild(btn);
		}
	}
	buildEmojiPop();

	function volumeValue() {
		var value = Number(els.mVol.value);
		return isFinite(value) ? value : 100;
	}

	function renderVolume() {
		els.mVolOut.textContent = volumeValue() + '%';
	}

	var previewAudio = null;
	var previewUrl = '';

	function stopPreview() {
		if (previewAudio) {
			previewAudio.pause();
			previewAudio.src = '';
			previewAudio = null;
		}
		if (previewUrl) {
			URL.revokeObjectURL(previewUrl);
			previewUrl = '';
		}
		els.mPreview.textContent = '▶ Прослушать';
	}

	function previewSound() {
		var sound = state.editingSound;
		if (!sound) return;
		stopPreview();
		els.mPreview.disabled = true;
		els.mPreview.textContent = 'Загружаю…';
		// The endpoint needs the session token and <audio src> cannot send a
		// header, so fetch the clip and play it from a blob URL.
		fetch(BASE + '/api/preview?id=' + encodeURIComponent(sound.id) + '&volume=' + volumeValue(), {
			headers: { 'X-Session-Token': getToken() },
		}).then(function (res) {
			if (!res.ok) {
				return res.json().catch(function () { return {}; }).then(function (data) {
					var err = new Error((data && data.error) || ('Ошибка ' + res.status));
					err.status = res.status;
					throw err;
				});
			}
			return res.blob();
		}).then(function (blob) {
			previewUrl = URL.createObjectURL(blob);
			var audio = new Audio(previewUrl);
			previewAudio = audio;
			audio.addEventListener('ended', stopPreview, { once: true });
			return audio.play().then(function () {
				els.mPreview.textContent = '■ Остановить';
			});
		}).catch(function (err) {
			stopPreview();
			if (err && err.status === 401) {
				authBlocked = true;
				syncAuth();
				return;
			}
			setStatus((err && err.message) || 'Не удалось прослушать звук', 'err');
		}).then(function () {
			els.mPreview.disabled = false;
		});
	}

	function openEditor(sound) {
		state.editingSound = sound;
		state.deleteArmed = false;
		stopPreview();
		els.modalTitle.textContent = sound.group === 'builtin' ? 'Встроенный звук' : 'Свой звук';
		els.mName.value = sound.name || '';
		els.mEmoji.value = sound.emoji || '';
		els.mVol.value = String(typeof sound.volume === 'number' ? sound.volume : 100);
		renderVolume();
		els.mDelete.hidden = false;
		els.mDelete.textContent = 'Удалить';
		els.mDelete.classList.remove('armed');
		if (state.deleteTimer) {
			clearTimeout(state.deleteTimer);
			state.deleteTimer = null;
		}
		els.emojiPop.hidden = true;
		els.modal.hidden = false;
		setTimeout(function () { els.mName.focus(); els.mName.select(); }, 0);
	}

	function closeEditor() {
		stopPreview();
		els.modal.hidden = true;
		state.editingSound = null;
		state.deleteArmed = false;
		if (state.deleteTimer) {
			clearTimeout(state.deleteTimer);
			state.deleteTimer = null;
		}
		els.mDelete.textContent = 'Удалить';
		els.mDelete.classList.remove('armed');
	}

	function saveEditor() {
		var sound = state.editingSound;
		if (!sound) return;
		var name = els.mName.value.trim();
		var emoji = els.mEmoji.value.trim();
		if (!name && !emoji) {
			setStatus('Укажите название или смайлик', 'err');
			return;
		}
		els.mSave.disabled = true;
		api('/api/sounds/update', {
			method: 'POST',
			auth: true,
			body: { id: sound.id, name: name, emoji: emoji, volume: volumeValue() },
		}).then(function (data) {
			applySounds(data.sounds);
			closeEditor();
			setStatus('Сохранено: ' + ((data.sound && data.sound.name) || name), 'ok');
		}).catch(function (err) {
			setStatus(err.message || 'Не получилось', 'err');
		}).then(function () {
			els.mSave.disabled = false;
		});
	}

	function deleteEditor() {
		var sound = state.editingSound;
		if (!sound) return;
		if (!state.deleteArmed) {
			state.deleteArmed = true;
			els.mDelete.textContent = 'Точно удалить?';
			els.mDelete.classList.add('armed');
			state.deleteTimer = setTimeout(function () {
				state.deleteArmed = false;
				state.deleteTimer = null;
				els.mDelete.textContent = 'Удалить';
				els.mDelete.classList.remove('armed');
			}, 3000);
			return;
		}
		els.mDelete.disabled = true;
		api('/api/sounds/delete', {
			method: 'POST',
			auth: true,
			body: { id: sound.id },
		}).then(function (data) {
			applySounds(data.sounds);
			closeEditor();
			setStatus('Звук удалён', 'ok');
		}).catch(function (err) {
			setStatus(err.message || 'Не получилось', 'err');
		}).then(function () {
			els.mDelete.disabled = false;
		});
	}

	function updateVoiceUi() {
		renderNote();
		renderSounds();
	}

	function playSound(sound, btn) {
		var channelId = ownChannel();
		if (!channelId) {
			setStatus('Сначала зайдите в голосовой канал', 'err');
			return;
		}
		btn.disabled = true;
		setStatus('Отправляю…');
		api('/api/play', {
			method: 'POST',
			auth: true,
			body: { channelId: channelId, soundId: sound.id },
		}).then(function () {
			setStatus('▶ ' + (sound.emoji || '') + ' ' + sound.name, 'ok');
		}).catch(function (err) {
			setStatus(err.message || 'Не получилось', 'err');
		}).then(function () {
			setTimeout(function () { btn.disabled = false; }, 400);
		});
	}

	function pollVoice() {
		if (!getToken()) return;
		api('/api/voice', { auth: true }).then(function (data) {
			var next = data.channelId || null;
			if (next === state.voiceChannelId) return;
			state.voiceChannelId = next;
			if (!state.loaded) return;
			updateVoiceUi();
		}).catch(function () {});
	}

	function upload(file) {
		if (!file || state.uploading) return;
		var maxMb = (state.config && state.config.maxUploadMb) || 25;
		if (file.size > maxMb * 1024 * 1024) {
			setStatus('Файл больше ' + maxMb + ' МБ', 'err');
			return;
		}
		state.uploading = true;
		els.up.classList.add('busy');
		setStatus('Загружаю ' + file.name + '…');
		api('/api/sounds', {
			method: 'POST',
			auth: true,
			raw: file,
			headers: { 'X-Filename': encodeURIComponent(file.name) },
		}).then(function (data) {
			if (state.config && data.sounds) state.config.sounds = data.sounds;
			renderSounds();
			setStatus('Добавлено: ' + ((data.sound && data.sound.name) || file.name), 'ok');
		}).catch(function (err) {
			setStatus(err.message || 'Не получилось', 'err');
		}).then(function () {
			state.uploading = false;
			els.up.classList.remove('busy');
			els.file.value = '';
		});
	}

	function load(force) {
		if (state.loading) return Promise.resolve();
		if (state.loaded && !force) return Promise.resolve();
		state.loading = true;
		setStatus('Загружаю звуки…');
		return Promise.all([
			api('/api/config'),
			api('/api/channels', { auth: true }),
		]).then(function (results) {
			state.config = results[0];
			state.channels = results[1].channels || [];
			state.voiceChannelId = results[1].voiceChannelId || null;
			applyMaster(state.config.masterVolume, true);
			if (state.config.botUserId && window.__stoatHiddenUserIds) {
				window.__stoatHiddenUserIds.add(state.config.botUserId);
			}
			state.loaded = true;
			updateVoiceUi();
			if (!state.channels.length) {
				setStatus('Вы не в сервере с ботом или бот не добавлен', 'err');
			} else if (!canPlay()) {
				setStatus('Звуки доступны из голосового канала');
			} else {
				setStatus('Готово');
			}
		}).catch(function (err) {
			state.loaded = false;
			if (err.status === 401) authBlocked = true;
			setStatus(err.status === 401 ? 'Войдите в Stoat заново' : (err.message || 'Ошибка загрузки'), 'err');
			syncAuth();
		}).then(function () {
			state.loading = false;
		});
	}

	// The call UI paints its speaking ring as a 2px outline on the little 24px
	// avatar tile of a LiveKit participant. The bot really does publish audio, so
	// livekit marks *it* as the active speaker and rings the bot. We draw the same
	// ring around the member who started the sound instead, and never let the bot
	// become "speaking" in the first place.
	var PAGE_CSS =
		'.stoat-sb-speaking{outline-color:var(--md-sys-color-primary,#23a55a)!important}' +
		'.stoat-sb-speaking-sm{outline:2px solid var(--md-sys-color-primary,#23a55a)!important;outline-offset:1px!important;border-radius:var(--borderRadius-circle,50%)!important}' +
		'.stoat-sb-bot{opacity:0!important;pointer-events:none!important}' +
		'.stoat-sb-bot-tile{outline-color:transparent!important}' +
		'.stoat-sb-join{min-width:min(360px,100%)!important;max-width:100%!important}';

	function ensurePageStyle() {
		if (!document.head || document.getElementById('stoat-sb-style')) return;
		var tag = document.createElement('style');
		tag.id = 'stoat-sb-style';
		tag.textContent = PAGE_CSS;
		document.head.appendChild(tag);
	}

	// The client's "Присоединиться к голосовому каналу" card sits in a popover
	// whose width is measured when it opens. Toggling the server member list
	// leaves that box narrow, and the card's max-width:100% then squeezes it
	// until the label wraps onto three lines. Tag it and keep the designed
	// width while it fits, so the member list no longer affects it; on a very
	// narrow chat column the card shrinks with its popover instead of spilling
	// across the member list.
	// (A third-party Avia plugin that widens the member list to the whole row
	// can still collapse the chat to a few pixels; the card then shrinks with
	// it, and that plugin has to be turned off to get the layout back.)
	function fixJoinCard() {
		var icons = document.getElementsByClassName('material-symbols-outlined');
		for (var i = 0; i < icons.length; i += 1) {
			if ((icons[i].textContent || '').trim() !== 'voice_chat') continue;
			var row = icons[i].parentElement && icons[i].parentElement.parentElement;
			if (row && row.classList && !row.classList.contains('stoat-sb-join')) {
				row.classList.add('stoat-sb-join');
			}
		}
	}

	var joinCardTimer = null;
	function scheduleJoinCardFix() {
		if (joinCardTimer) return;
		joinCardTimer = setTimeout(function () {
			joinCardTimer = null;
			fixJoinCard();
		}, 300);
	}

	function watchJoinCard() {
		fixJoinCard();
		if (typeof MutationObserver !== 'function') return;
		// The card is rendered on route changes, so look again whenever the view
		// changes; the throttle keeps it to at most one small scan per 300 ms.
		new MutationObserver(scheduleJoinCardFix).observe(document.body, {
			childList: true,
			subtree: true,
		});
	}

	// The avatar is an <img> inside <svg><foreignObject>; the outline has to go
	// on the tile div that wraps the whole svg, not on the image itself.
	function avatarTile(img) {
		if (!img) return null;
		var rect = img.getBoundingClientRect();
		var node = img.parentElement;
		for (var depth = 0; node && node !== document.body && depth < 9; depth += 1) {
			if (node.tagName === 'DIV') {
				var r = node.getBoundingClientRect();
				var same = Math.abs(r.width - rect.width) <= 1.5 && Math.abs(r.height - rect.height) <= 1.5;
				if (same && !node.closest('svg')) return node;
			}
			node = node.parentElement;
		}
		return null;
	}

	function avatarCount(parent) {
		var imgs = parent.querySelectorAll('img');
		var count = 0;
		for (var i = 0; i < imgs.length; i += 1) {
			var r = imgs[i].getBoundingClientRect();
			if (r.width >= 20 && r.width <= 40) count += 1;
		}
		return count;
	}

	function muteOne(participant) {
		if (!participant || participant.identity !== BOT_ID || participant.__sbMuted) return;
		participant.__sbMuted = true;
		var original = participant.setIsSpeaking;
		if (typeof original !== 'function') return;
		// The sound itself comes from the bot's audio track; only its speaking
		// flag (the ring) is suppressed.
		participant.setIsSpeaking = function () { return original.call(this, false); };
		if (participant.isSpeaking) original.call(participant, false);
	}

	function muteBotParticipant(room) {
		if (!room || !BOT_ID) return;
		if (room.localParticipant) muteOne(room.localParticipant);
		if (room.remoteParticipants && room.remoteParticipants.forEach) {
			room.remoteParticipants.forEach(muteOne);
		}
	}

	function ringRequester(data, durationMs) {
		var paths = [];
		if (data.avatar) paths.push(String(data.avatar));
		if (data.userId) paths.push('/api/users/' + data.userId + '/default_avatar');
		if (!paths.length) return;

		var until = Date.now() + Math.max(500, Math.min(16000, durationMs || 1000)) + 200;

		function clear() {
			var nodes = document.querySelectorAll('.stoat-sb-speaking, .stoat-sb-speaking-sm');
			for (var i = 0; i < nodes.length; i += 1) {
				nodes[i].classList.remove('stoat-sb-speaking');
				nodes[i].classList.remove('stoat-sb-speaking-sm');
			}
		}

		function paint() {
			muteBotParticipant(window.__stoatRoom);

			// The call grid paints "speaking" by colouring the 3px outline of the
			// whole .vc_tile. Do the same for the requester's tile, and keep the
			// bot's outline transparent.
			var tiles = document.querySelectorAll('.vc_tile');
			for (var t = 0; t < tiles.length; t += 1) {
				var tile = tiles[t];
				if (BOT_ID && tile.querySelector('img[src*="/api/users/' + BOT_ID + '/default_avatar"]')) {
					tile.classList.add('stoat-sb-bot-tile');
				}
				for (var k = 0; k < paths.length; k += 1) {
					if (tile.querySelector('img[src*="' + paths[k] + '"]')) {
						tile.classList.add('stoat-sb-speaking');
						break;
					}
				}
			}

			// The small 24px participant avatars (sidebar / call preview) use the
			// same idea but with a 2px circular outline.
			var imgs = document.querySelectorAll('img');
			for (var i = 0; i < imgs.length; i += 1) {
				var src = imgs[i].getAttribute('src') || '';
				var matched = false;
				for (var j = 0; j < paths.length; j += 1) {
					if (src.indexOf(paths[j]) !== -1) { matched = true; break; }
				}
				if (!matched) continue;
				var small = avatarTile(imgs[i]);
				if (!small) continue;
				var r = small.getBoundingClientRect();
				if (r.width < 20 || r.width > 40) continue;
				// Only the participant strip lays out several 24px avatars as
				// siblings; this avoids ringing the same avatar in a chat row.
				var parent = small.parentElement;
				if (!parent || avatarCount(parent) < 2) continue;
				small.classList.add('stoat-sb-speaking-sm');
			}

			// Hide the bot's face in the small avatar strip. The big call tile is
			// left in place: it is what carries the audio element.
			var botImgs = document.querySelectorAll('img[src*="/api/users/' + BOT_ID + '/default_avatar"]');
			for (var b = 0; b < botImgs.length; b += 1) {
				var botSmall = avatarTile(botImgs[b]);
				if (!botSmall) continue;
				var bw = botSmall.getBoundingClientRect().width;
				if (bw < 20 || bw > 40) continue;
				botSmall.classList.add('stoat-sb-bot');
			}
		}

		ensurePageStyle();
		clear();
		paint();
		var timer = setInterval(function () {
			if (Date.now() >= until) {
				clearInterval(timer);
				clear();
				return;
			}
			paint();
		}, 180);
	}

	// The client's speaking indicator is livekit's participant.isSpeaking. The
	// bundle pass stores the live Room in window.__stoatRoom, so we can mark the
	// member who started a sound as speaking for its duration too. The DOM ring
	// above does not depend on this, it is a fallback that looks exactly native.
	function flashSpeaking(userId, durationMs, channelId) {
		if (!userId || !channelId) return;
		var room = window.__stoatRoom;
		if (!room || !room.name || room.name !== channelId) return;
		muteBotParticipant(room);

		var participant = null;
		if (room.localParticipant && room.localParticipant.identity === userId) {
			participant = room.localParticipant;
		} else if (room.remoteParticipants && room.remoteParticipants.forEach) {
			room.remoteParticipants.forEach(function (candidate) {
				if (candidate.identity === userId) participant = candidate;
			});
		}
		if (!participant || typeof participant.setIsSpeaking !== 'function') return;

		var until = Date.now() + Math.max(400, Math.min(16000, durationMs || 1000));
		participant.setIsSpeaking(true);
		var timer = setInterval(function () {
			var left = until - Date.now();
			if (left <= 0) {
				clearInterval(timer);
				if (participant && typeof participant.setIsSpeaking === 'function') {
					participant.setIsSpeaking(false);
				}
				return;
			}
			if (participant.isSpeaking !== true) participant.setIsSpeaking(true);
		}, 150);
	}

	var eventsRetry = null;
	var eventsPending = false;

	function closeEvents() {
		if (state.events) {
			state.events.close();
			state.events = null;
		}
		if (eventsRetry) {
			clearTimeout(eventsRetry);
			eventsRetry = null;
		}
	}

	function scheduleEventsReconnect() {
		if (eventsRetry || !isAuthorized()) return;
		eventsRetry = setTimeout(function () {
			eventsRetry = null;
			connectEvents();
		}, 5000);
	}

	function connectEvents() {
		if (!window.EventSource || state.events || eventsPending) return;
		if (!isAuthorized()) return;
		eventsPending = true;
		// EventSource cannot send headers, so the server issues a short-lived
		// ticket and the stream URL carries no session token.
		api('/api/events/ticket', { auth: true }).then(function (data) {
			eventsPending = false;
			if (!data || !data.ticket) {
				scheduleEventsReconnect();
				return;
			}
			if (!isAuthorized()) return;

			var events = new EventSource(BASE + '/api/events?ticket=' + encodeURIComponent(data.ticket));
			state.events = events;
			events.addEventListener('sounds', function (event) {
				try {
					var data = JSON.parse(event.data);
					if (!state.config || !data.sounds) return;
					state.config.sounds = data.sounds;
					if (state.loaded) renderSounds();
				} catch (e) {}
			});
			events.addEventListener('settings', function (event) {
				try {
					var data = JSON.parse(event.data);
					if (data && typeof data.masterVolume === 'number') applyMaster(data.masterVolume);
				} catch (e) {}
			});
			events.addEventListener('play', function (event) {
				try {
					var data = JSON.parse(event.data);
					if (!data || !data.channelId) return;
					flashSpeaking(data.userId, data.durationMs, data.channelId);
					ringRequester(data, data.durationMs);
					if (state.voiceChannelId && data.channelId === state.voiceChannelId) {
						var who = data.displayName || data.username || 'Кто-то';
						setStatus('🔊 ' + who + ': ' + (data.emoji ? data.emoji + ' ' : '') + (data.name || 'звук'), 'ok');
					}
				} catch (e) {}
			});
			// The ticket expires after two minutes: a dropped stream reconnects
			// with a fresh one instead of retrying the old URL forever.
			events.addEventListener('error', function () {
				closeEvents();
				scheduleEventsReconnect();
			});
		}).catch(function (err) {
			eventsPending = false;
			if (err && err.status === 401) {
				authBlocked = true;
				syncAuth();
				return;
			}
			scheduleEventsReconnect();
		});
	}

	function open() {
		if (!isAuthorized()) {
			syncAuth();
			return;
		}
		els.panel.hidden = false;
		load(false).then(function () {
			pollVoice();
		});
		connectEvents();
		if (state.timer) clearInterval(state.timer);
		state.timer = setInterval(function () {
			pollVoice();
		}, 5000);
	}

	function close() {
		closeEditor();
		els.panel.hidden = true;
		if (state.timer) {
			clearInterval(state.timer);
			state.timer = null;
		}
	}

	els.fab.addEventListener('click', function () {
		if (els.panel.hidden) open(); else close();
	});
	els.close.addEventListener('click', close);
	els.edit.addEventListener('click', function () {
		state.editing = !state.editing;
		renderSounds();
		setStatus(state.editing ? 'Клик по звуку — изменить название, громкость или удалить' : '');
	});
	els.mCancel.addEventListener('click', closeEditor);
	els.mSave.addEventListener('click', saveEditor);
	els.mDelete.addEventListener('click', deleteEditor);
	els.mPreview.addEventListener('click', function () {
		if (previewAudio) stopPreview(); else previewSound();
	});
	els.mVol.addEventListener('input', renderVolume);
	els.mVol.addEventListener('change', stopPreview);
	els.master.addEventListener('input', renderMaster);
	els.master.addEventListener('change', saveMaster);
	els.modal.addEventListener('click', function (event) {
		if (event.target === els.modal) closeEditor();
	});
	els.mName.addEventListener('keydown', function (event) {
		if (event.key === 'Enter') saveEditor();
	});
	els.mEmoji.addEventListener('keydown', function (event) {
		if (event.key === 'Enter') saveEditor();
	});
	els.mEmojiPick.addEventListener('click', function () {
		els.emojiPop.hidden = !els.emojiPop.hidden;
	});
	root.addEventListener('click', function (event) {
		if (els.emojiPop.hidden) return;
		var path = event.composedPath ? event.composedPath() : [];
		if (path.indexOf(els.emojiPop) !== -1 || path.indexOf(els.mEmojiPick) !== -1) return;
		els.emojiPop.hidden = true;
	});
	els.refresh.addEventListener('click', function () {
		state.loaded = false;
		load(true);
	});
	els.up.addEventListener('click', function () {
		if (!state.uploading) els.file.click();
	});
	els.file.addEventListener('change', function () {
		upload(els.file.files && els.file.files[0]);
	});
	document.addEventListener('keydown', function (ev) {
		if (ev.key !== 'Escape') return;
		if (!els.modal.hidden) closeEditor();
		else if (!els.panel.hidden) close();
	});
	document.addEventListener('pointerover', scheduleJoinCardFix, true);
	document.addEventListener('click', scheduleJoinCardFix, true);

	function mount() {
		if (!document.body) {
			setTimeout(mount, 200);
			return;
		}
		if (!document.getElementById('stoat-soundboard')) document.body.appendChild(host);
		ensurePageStyle();
		syncAuth();
		checkSession();
		// Logging in or out rewrites localStorage.auth without a reload, so keep
		// watching it; the read is a single localStorage.getItem per second.
		if (!authTimer) authTimer = setInterval(syncAuth, 1000);
		watchJoinCard();
		connectEvents();
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', mount);
	} else {
		mount();
	}
})();`.replace("__SOUNDBOARD_BOT_ID__", BOT_ID);

// The client's sidebar preview lists LiveKit participants (not Stoat voice
// states) while you are in a call, so the bot would otherwise show up there as
// a muted placeholder. useTracks() is the single place that builds those lists;
// wrapping it lets us drop placeholders for the bot while keeping its real
// audio track (which is what plays the sounds).
function hideBotFromTrackLists(source) {
  if (source.includes("function tA_raw(")) return source;

  const start = "function tA(t=[ke.Source.Camera";
  const end = "return r()})}function V_e(t,e){";
  if (!source.includes(start)) return source;
  if (!source.includes(end)) {
    console.log("soundboard patch: WARNING useTracks end anchor not found; the bot may appear in the call participant list");
    return source;
  }

  return source
    .replace(start, "function tA_raw(t=[ke.Source.Camera")
    .replace(
      end,
      "return r()})}" +
        "function tA(...a){const q=tA_raw(...a);return()=>q().filter(r=>!(r&&!r.publication&&r.participant&&window.__stoatHiddenUserIds&&window.__stoatHiddenUserIds.has(r.participant.identity)))}" +
        "function V_e(t,e){",
    );
}

// Speaking state lives on the livekit Room's participants, and the bundle keeps
// the room to itself. The constructor creates its participant map with this
// exact sequence, so we can stash the instance on window for the snippet above.
// flashSpeaking() then calls participant.setIsSpeaking(true), which emits
// IsSpeakingChanged — the same event the client listens to for the green ring.
function exposeRoomInstance(source) {
  const anchor = 'this.remoteParticipants=new Map,';
  if (source.includes('globalThis.__stoatRoom=this')) {
    roomAnchorSeen = true;
    return source;
  }
  if (!source.includes(anchor)) return source;
  roomAnchorSeen = true;
  return source.replace(anchor, `${anchor}globalThis.__stoatRoom=this,`);
}

let roomAnchorSeen = false;

const assetsDir = path.join(DIR, "assets");
const candidates = fs
  .readdirSync(assetsDir)
  .filter((f) => /^index-.*\.js$/.test(f) && !f.endsWith(".map"));

const changed = [];

for (const name of candidates) {
  const file = path.join(assetsDir, name);
  const before = fs.readFileSync(file, "utf8");
  let after = before;

  if (!after.includes(MARK)) after = SNIPPET + "\n" + after;
  after = hideBotFromTrackLists(after);
  after = exposeRoomInstance(after);

  if (after === before) continue;
  fs.writeFileSync(file, after);
  changed.push(name);
}

if (!roomAnchorSeen) {
  console.log('soundboard patch: WARNING livekit Room constructor anchor not found; speaker highlight disabled');
}

const swFile = path.join(DIR, "serviceWorker.js");
const htmlFile = path.join(DIR, "index.html");

if (changed.length === 0) {
  console.log("soundboard patch: bundles already patched, nothing to do");
} else {
  // A patched bundle keeps its build-time filename, so after a deploy the
  // browser (or the service worker) can still hand out the previous copy from
  // its cache. Put the patch tag in the entry script URL and in the service
  // worker's precache list, so every TAG is a URL the cache has never seen.
  let html = fs.readFileSync(htmlFile, "utf8");
  let htmlChanged = false;

  let sw = fs.readFileSync(swFile, "utf8");
  let bumped = 0;

  for (const name of changed) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const refRe = new RegExp(`(src|href)="([./]*assets/${escaped})(\\?[^"]*)?"`, "g");

    html = html.replace(refRe, (_m, attr, url) => {
      htmlChanged = true;
      return `${attr}="${url}?v=${TAG}"`;
    });

    sw = sw.replace(
      new RegExp(`"revision":(null|"[^"]*"),"url":"assets/${escaped}(\\?[^"]*)?"`, "g"),
      (_m, _rev) => {
        bumped += 1;
        return `"revision":"${TAG}","url":"assets/${name}?v=${TAG}"`;
      },
    );
  }

  if (htmlChanged) {
    fs.writeFileSync(htmlFile, html);
    // The app shell now points at a different entry URL, so its own precache
    // entry has to be refreshed as well; otherwise the service worker would
    // keep serving the previous HTML.
    sw = sw.replace(
      /"revision":(null|"[^"]*"),"url":"index\.html"/g,
      `"revision":"${TAG}","url":"index.html"`,
    );
  }

  if (bumped === 0) {
    console.log("soundboard patch: WARNING found no matching service worker entries");
  } else {
    fs.writeFileSync(swFile, sw);
    console.log(`soundboard patch: ${changed.join(", ")}; service worker revisions bumped: ${bumped}`);
  }
}
