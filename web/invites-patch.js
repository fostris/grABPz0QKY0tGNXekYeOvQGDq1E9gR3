// In-client invite management for the instance owner.
//
// Like soundboard-patch.js and status-patch.js, this pass prepends a
// self-contained IIFE to the app bundle on every web container start. The UI
// lives in a shadow root and talks to the `invites` service on the same origin:
//
//   GET  /invites/api/me              whether the session may manage invites
//   GET  /invites/api/invites         codes, expiry and use counters
//   POST /invites/api/invites         create codes
//   POST /invites/api/invites/revoke  delete a code
//
// Only `privileged` accounts see the button; everyone else gets the same 403
// from the service and no UI at all. The registration gate in the service is
// what enforces expiry and use limits (see invites/server.js).
//
// The bundle is patched in place, so its service-worker revision is bumped with
// the other patches' tags preserved.

const fs = require("fs");
const path = require("path");

const DIR = process.env.INVITES_WEB_DIR || "/app/dist_injected";
const TAG = "invites-patch-1";
const MARK = "__stoatInvitesPatch";

const SNIPPET = String.raw`(() => {
	if (window.__stoatInvitesPatch) return;
	window.__stoatInvitesPatch = true;

	var BASE = '/invites';
	var state = {
		access: false,
		checking: false,
		loaded: false,
		loading: null,
		token: '',
		invites: [],
		created: [],
		filter: 'all',
		poll: null,
		createBusy: false,
		confirmCode: null,
		confirmTimer: null,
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

	function api(pathname, opts) {
		opts = opts || {};
		var headers = { 'X-Session-Token': getToken() };
		if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
		return fetch(BASE + pathname, {
			method: opts.method || 'GET',
			headers: headers,
			body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
		}).then(function (res) {
			return res.json().catch(function () { return {}; }).then(function (data) {
				if (!res.ok) {
					var err = new Error((data && (data.error || data.type)) || ('Ошибка ' + res.status));
					err.status = res.status;
					err.data = data;
					throw err;
				}
				return data;
			});
		});
	}

	var STYLE = [
		':host{all:initial}',
		'*{box-sizing:border-box}',
		'.wrap{position:fixed;right:66px;bottom:76px;z-index:2147483001;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:13px;color:#eee;display:flex;flex-direction:column;align-items:flex-end;gap:8px}',
		'.fab{width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;font-size:20px;line-height:1;color:#fff;background:linear-gradient(145deg,#1f9d74,#39c99a);box-shadow:0 6px 18px rgba(0,0,0,.45);transition:transform .12s ease,filter .12s ease}',
		'.fab:hover{transform:translateY(-1px);filter:brightness(1.08)}',
		'.fab:active{transform:translateY(0)}',
		'.panel{width:min(430px,calc(100vw - 24px));max-height:74vh;overflow:auto;border-radius:12px;background:rgba(24,24,29,.97);border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 48px rgba(0,0,0,.55);padding:12px}',
		'.panel[hidden]{display:none}',
		'.head{display:flex;align-items:center;gap:6px;margin-bottom:8px}',
		'.title{font-weight:600;font-size:13px;letter-spacing:.2px}',
		'.ver{font-size:9px;opacity:.38;letter-spacing:.4px}',
		'.spacer{flex:1}',
		'.icon{width:24px;height:24px;border-radius:6px;border:0;background:rgba(255,255,255,.07);color:#ddd;cursor:pointer;font-size:13px;line-height:1}',
		'.icon:hover{background:rgba(255,255,255,.15)}',
		'.stats{margin:0 0 8px;font-size:11px;opacity:.75;line-height:1.4}',
		'.create{padding:10px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);margin-bottom:10px}',
		'.row{display:grid;grid-template-columns:1fr 1fr 1.25fr;gap:8px}',
		'.create label{display:block;font-size:10px;opacity:.7;line-height:1.3}',
		'.create input,.create select{display:block;width:100%;margin-top:3px;padding:6px 7px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:#15151a;color:#eee;font:inherit;font-size:12px;outline:none}',
		'.create input:focus,.create select:focus{border-color:#39c99a}',
		'.create .wide{margin-top:8px}',
		'.primary{width:100%;margin-top:8px;padding:8px 10px;border-radius:8px;border:0;cursor:pointer;font:inherit;font-size:12px;font-weight:600;color:#fff;background:#1f9d74}',
		'.primary:hover{background:#25b386}',
		'.primary:disabled{opacity:.55;cursor:wait}',
		'.tabs{display:flex;gap:6px;margin:0 0 8px}',
		'.tabs button{flex:1;padding:6px 8px;border-radius:8px;border:0;cursor:pointer;font:inherit;font-size:11px;color:#ddd;background:rgba(255,255,255,.06)}',
		'.tabs button:hover{background:rgba(255,255,255,.13)}',
		'.tabs button.active{background:rgba(57,201,154,.2);color:#8ff0c8}',
		'.list{display:flex;flex-direction:column;gap:7px}',
		'.inv{padding:8px 9px;border-radius:9px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07)}',
		'.inv-top{display:flex;align-items:center;gap:6px}',
		'.inv code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;letter-spacing:.3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
		'.badge{flex:none;padding:2px 6px;border-radius:999px;font-size:9px;line-height:1.4;letter-spacing:.2px}',
		'.badge.free{background:rgba(57,201,154,.16);color:#8ff0c8}',
		'.badge.partial{background:rgba(88,101,242,.2);color:#b8c0ff}',
		'.badge.used{background:rgba(255,255,255,.09);color:#aaa}',
		'.badge.expired{background:rgba(255,92,108,.14);color:#ff9c9c}',
		'.mini{width:22px;height:22px;flex:none;border-radius:6px;border:0;cursor:pointer;font-size:11px;line-height:1;color:#ccc;background:rgba(255,255,255,.06)}',
		'.mini:hover{background:rgba(255,255,255,.15)}',
		'.revoke{flex:none;margin-left:auto;padding:3px 7px;border-radius:7px;border:0;cursor:pointer;font:inherit;font-size:10px;color:#ffb3b3;background:rgba(255,92,108,.11)}',
		'.revoke:hover{background:rgba(255,92,108,.22)}',
		'.revoke.armed{background:#c8323f;color:#fff}',
		'.revoke:disabled{opacity:.5;cursor:wait}',
		'.meta{margin-top:4px;font-size:10px;opacity:.62;line-height:1.35}',
		'.inv-note{margin-top:3px;font-size:10px;opacity:.82;line-height:1.35;color:#ffd7a3;overflow-wrap:anywhere}',
		'.empty{padding:14px 4px;text-align:center;font-size:11px;opacity:.6;line-height:1.4}',
		'.created{margin:0 0 10px;padding:9px;border-radius:9px;background:rgba(57,201,154,.07);border:1px solid rgba(57,201,154,.22)}',
		'.created[hidden]{display:none}',
		'.created-title{font-size:11px;font-weight:600;color:#8ff0c8;margin-bottom:6px}',
		'.created-row{display:flex;align-items:center;gap:6px;margin-bottom:4px}',
		'.created-row code{flex:1;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
		'.created-actions{display:flex;gap:6px;margin-top:7px}',
		'.created-actions button{flex:1;padding:5px 7px;border-radius:7px;border:0;cursor:pointer;font:inherit;font-size:10px;color:#eee;background:rgba(255,255,255,.09)}',
		'.created-actions button:hover{background:rgba(255,255,255,.17)}',
		'.status{min-height:15px;margin-top:8px;font-size:11px;opacity:.72;line-height:1.3;overflow-wrap:anywhere}',
		'.status.err{color:#ff9c9c;opacity:1}',
		'.status.ok{color:#8fe3a8;opacity:1}',
	].join('');

	var host = document.createElement('div');
	host.id = 'stoat-invites';
	host.style.display = 'none';
	var root = host.attachShadow({ mode: 'open' });
	root.innerHTML =
		'<style>' + STYLE + '</style>' +
		'<div class="wrap">' +
		'<div class="panel" hidden>' +
		'<div class="head"><span class="title">Инвайты</span><span class="ver">v1</span><span class="spacer"></span>' +
		'<button class="icon refresh" type="button" title="Обновить">↻</button>' +
		'<button class="icon close" type="button" title="Закрыть">✕</button></div>' +
		'<div class="stats"></div>' +
		'<div class="create">' +
		'<div class="row">' +
		'<label>Кодов<input class="c-count" type="number" min="1" max="20" step="1" value="1"></label>' +
		'<label>На код<input class="c-uses" type="number" min="1" max="100" step="1" value="1"></label>' +
		'<label>Срок<select class="c-exp"><option value="">Бессрочно</option><option value="1">1 час</option><option value="24">24 часа</option><option value="168">7 дней</option><option value="720">30 дней</option></select></label>' +
		'</div>' +
		'<label class="wide">Заметка<input class="c-note" maxlength="200" placeholder="Кому или зачем"></label>' +
		'<button class="primary create-btn" type="button">Создать коды</button>' +
		'</div>' +
		'<div class="created" hidden></div>' +
		'<div class="tabs"><button type="button" data-filter="all" class="active">Все</button><button type="button" data-filter="free">Доступные</button><button type="button" data-filter="done">Завершённые</button></div>' +
		'<div class="list"></div>' +
		'<div class="status"></div>' +
		'</div>' +
		'<button class="fab" type="button" title="Управление инвайтами">🎟</button>' +
		'</div>';

	var els = {
		panel: root.querySelector('.panel'),
		fab: root.querySelector('.fab'),
		refresh: root.querySelector('.refresh'),
		close: root.querySelector('.close'),
		stats: root.querySelector('.stats'),
		count: root.querySelector('.c-count'),
		uses: root.querySelector('.c-uses'),
		exp: root.querySelector('.c-exp'),
		note: root.querySelector('.c-note'),
		create: root.querySelector('.create-btn'),
		created: root.querySelector('.created'),
		tabs: root.querySelector('.tabs'),
		list: root.querySelector('.list'),
		status: root.querySelector('.status'),
	};

	// The client's global keyboard handler sends keystrokes into the chat when
	// they come from the shadow root, so keep them here.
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

	function fmt(value) {
		if (!value) return 'бессрочно';
		try {
			return new Intl.DateTimeFormat('ru-RU', {
				day: '2-digit', month: '2-digit', year: 'numeric',
				hour: '2-digit', minute: '2-digit',
			}).format(new Date(value));
		} catch (e) {
			return String(value);
		}
	}

	function fallbackCopy(text) {
		var area = document.createElement('textarea');
		area.value = text;
		area.setAttribute('readonly', '');
		area.style.position = 'fixed';
		area.style.top = '0';
		area.style.left = '0';
		area.style.opacity = '0';
		document.body.appendChild(area);
		area.focus();
		area.select();
		var ok = false;
		try { ok = document.execCommand('copy'); } catch (e) {}
		document.body.removeChild(area);
		return ok;
	}

	function copy(text, label) {
		function done(ok) {
			setStatus(ok ? label + ' скопирован' : 'Не удалось скопировать', ok ? 'ok' : 'err');
		}
		if (navigator.clipboard && navigator.clipboard.writeText) {
			navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(fallbackCopy(text)); });
		} else {
			done(fallbackCopy(text));
		}
	}

	function inviteText(codes) {
		var origin = location.origin;
		return codes.map(function (code) {
			return 'Сервер: ' + origin + '\nКод-приглашение: ' + code;
		}).join('\n\n');
	}

	function label(status) {
		if (status === 'free') return 'свободен';
		if (status === 'partial') return 'частично';
		if (status === 'expired') return 'истёк';
		return 'использован';
	}

	function renderStats() {
		var free = 0;
		var used = 0;
		var expired = 0;
		state.invites.forEach(function (invite) {
			if (invite.status === 'free' || invite.status === 'partial') free += 1;
			else if (invite.status === 'expired') expired += 1;
			else used += 1;
		});
		els.stats.textContent = free + ' доступно · ' + used + ' использовано · ' + expired + ' истекло';
	}

	function renderCreated() {
		els.created.innerHTML = '';
		if (!state.created.length) {
			els.created.hidden = true;
			return;
		}

		var title = document.createElement('div');
		title.className = 'created-title';
		title.textContent = state.created.length === 1 ? 'Код создан' : 'Коды созданы';
		els.created.appendChild(title);

		state.created.forEach(function (invite) {
			var row = document.createElement('div');
			row.className = 'created-row';
			var code = document.createElement('code');
			code.textContent = invite.code;
			var button = document.createElement('button');
			button.type = 'button';
			button.className = 'mini';
			button.title = 'Скопировать код';
			button.textContent = '⧉';
			button.addEventListener('click', function () { copy(invite.code, 'Код'); });
			row.appendChild(code);
			row.appendChild(button);
			els.created.appendChild(row);
		});

		var actions = document.createElement('div');
		actions.className = 'created-actions';
		var all = document.createElement('button');
		all.type = 'button';
		all.textContent = 'Скопировать все';
		all.addEventListener('click', function () {
			copy(state.created.map(function (invite) { return invite.code; }).join('\n'), 'Список кодов');
		});
		var text = document.createElement('button');
		text.type = 'button';
		text.textContent = 'Текст приглашения';
		text.addEventListener('click', function () {
			copy(inviteText(state.created.map(function (invite) { return invite.code; })), 'Текст приглашения');
		});
		actions.appendChild(all);
		actions.appendChild(text);
		els.created.appendChild(actions);
		els.created.hidden = false;
	}

	function filteredInvites() {
		if (state.filter === 'free') {
			return state.invites.filter(function (invite) {
				return invite.status === 'free' || invite.status === 'partial';
			});
		}
		if (state.filter === 'done') {
			return state.invites.filter(function (invite) {
				return invite.status === 'used' || invite.status === 'expired';
			});
		}
		return state.invites;
	}

	function renderList() {
		els.list.innerHTML = '';
		var invites = filteredInvites();
		if (!invites.length) {
			var empty = document.createElement('div');
			empty.className = 'empty';
			empty.textContent = state.invites.length
				? 'В этой группе кодов нет.'
				: 'Кодов пока нет. Создайте первый выше.';
			els.list.appendChild(empty);
			return;
		}

		invites.forEach(function (invite) {
			var row = document.createElement('div');
			row.className = 'inv';

			var top = document.createElement('div');
			top.className = 'inv-top';

			var code = document.createElement('code');
			code.textContent = invite.code;
			code.title = invite.code;
			top.appendChild(code);

			var badge = document.createElement('span');
			badge.className = 'badge ' + invite.status;
			badge.textContent = label(invite.status);
			top.appendChild(badge);

			var copyButton = document.createElement('button');
			copyButton.type = 'button';
			copyButton.className = 'mini';
			copyButton.title = 'Скопировать код';
			copyButton.textContent = '⧉';
			copyButton.addEventListener('click', function () { copy(invite.code, 'Код'); });
			top.appendChild(copyButton);

			var revokeButton = document.createElement('button');
			revokeButton.type = 'button';
			revokeButton.className = 'revoke';
			revokeButton.textContent = invite.status === 'used' || invite.status === 'expired' ? 'Удалить' : 'Отозвать';
			if (state.confirmCode === invite.code) {
				revokeButton.textContent = 'Точно?';
				revokeButton.classList.add('armed');
			}
			revokeButton.addEventListener('click', function () { revoke(invite, revokeButton); });
			top.appendChild(revokeButton);

			row.appendChild(top);

			var meta = document.createElement('div');
			meta.className = 'meta';
			var pieces = [invite.uses + '/' + invite.maxUses + ' исп.'];
			pieces.push(invite.expiresAt ? 'до ' + fmt(invite.expiresAt) : 'бессрочно');
			if (invite.claimedByName) pieces.push('кем: ' + invite.claimedByName);
			if (invite.createdAt) pieces.push('создан ' + fmt(invite.createdAt));
			meta.textContent = pieces.join(' · ');
			row.appendChild(meta);

			if (invite.note) {
				var note = document.createElement('div');
				note.className = 'inv-note';
				note.textContent = invite.note;
				row.appendChild(note);
			}

			els.list.appendChild(row);
		});
	}

	function render() {
		renderStats();
		renderList();
		renderCreated();
	}

	function resetConfirm() {
		state.confirmCode = null;
		if (state.confirmTimer) {
			clearTimeout(state.confirmTimer);
			state.confirmTimer = null;
		}
	}

	function revoke(invite, button) {
		if (state.confirmCode !== invite.code) {
			resetConfirm();
			state.confirmCode = invite.code;
			button.textContent = 'Точно?';
			button.classList.add('armed');
			state.confirmTimer = setTimeout(function () {
				state.confirmCode = null;
				state.confirmTimer = null;
				renderList();
			}, 3000);
			return;
		}

		resetConfirm();
		button.disabled = true;
		var token = state.token;
		api('/api/invites/revoke', { method: 'POST', body: { code: invite.code } })
			.then(function () {
				if (token !== state.token) return false;
				setStatus(invite.status === 'used' || invite.status === 'expired' ? 'Код удалён' : 'Код отозван', 'ok');
				return load(true);
			})
			.catch(function (err) {
				if (token !== state.token) return;
				if (err.status === 401 || err.status === 403) {
					setAccess(false);
					return;
				}
				setStatus(err.message || 'Не получилось', 'err');
				button.disabled = false;
			});
	}

	// Resolves to true when the list was refreshed, false on error. Callers use
	// that to avoid replacing a real error with an "Обновлено" toast.
	function load(force) {
		if (state.loading) return state.loading;
		if (state.loaded && !force) return Promise.resolve(true);
		var token = state.token;
		state.loading = api('/api/invites')
			.then(function (data) {
				if (token !== state.token) return false;
				state.invites = data.invites || [];
				state.loaded = true;
				render();
				return true;
			})
			.catch(function (err) {
				if (token !== state.token) return false;
				if (err.status === 401 || err.status === 403) {
					setAccess(false);
					return false;
				}
				setStatus(err.message || 'Не удалось загрузить коды', 'err');
				return false;
			})
			.then(function (ok) {
				if (token === state.token) state.loading = null;
				return ok;
			});
		return state.loading;
	}

	function create() {
		if (state.createBusy) return;
		state.createBusy = true;
		els.create.disabled = true;
		setStatus('Создаю…');

		var hours = els.exp.value;
		var token = state.token;
		api('/api/invites', {
			method: 'POST',
			body: {
				count: Number(els.count.value) || 1,
				maxUses: Number(els.uses.value) || 1,
				expiresInHours: hours === '' ? null : Number(hours),
				note: els.note.value,
			},
		})
			.then(function (data) {
				if (token !== state.token) return false;
				state.created = data.invites || [];
				els.note.value = '';
				renderCreated();
				return load(true);
			})
			.then(function (ok) {
				if (token !== state.token) return;
				if (ok !== false) setStatus('Готово: ' + state.created.length + ' шт.', 'ok');
			})
			.catch(function (err) {
				if (token !== state.token) return;
				if (err.status === 401 || err.status === 403) {
					setAccess(false);
					return;
				}
				setStatus(err.message || 'Не удалось создать коды', 'err');
			})
			.then(function () {
				state.createBusy = false;
				els.create.disabled = false;
			});
	}

	function close() {
		els.panel.hidden = true;
		resetConfirm();
		if (state.poll) {
			clearInterval(state.poll);
			state.poll = null;
		}
	}

	function open() {
		if (!state.access) {
			checkAccess();
			return;
		}
		els.panel.hidden = false;
		setStatus('Загружаю…');
		load(true).then(function (ok) {
			if (!ok || els.panel.hidden) return;
			if (els.status.textContent === 'Загружаю…') setStatus('');
		});
		if (state.poll) clearInterval(state.poll);
		state.poll = setInterval(function () {
			if (!els.panel.hidden) load(true);
		}, 20000);
	}

	function setAccess(value) {
		value = !!value;
		if (value === state.access) return;
		state.access = value;
		host.style.display = value ? '' : 'none';
		if (!value) {
			close();
			state.loaded = false;
			state.invites = [];
		} else {
			load(false);
		}
	}

	function checkAccess() {
		var token = state.token;
		if (!token) {
			setAccess(false);
			return;
		}
		if (state.checking) return;
		state.checking = true;
		api('/api/me')
			.then(function (me) {
				if (token === state.token) setAccess(!!(me && me.privileged));
			})
			.catch(function (err) {
				if (token !== state.token) return;
				// A 5xx or a network blip must not make the button disappear; only
				// a rejected session or a non-privileged account does.
				if (err && (err.status === 401 || err.status === 403)) setAccess(false);
			})
			.then(function () {
				state.checking = false;
				if (getToken() !== token) checkAccess();
			});
	}

	function syncToken() {
		var token = getToken();
		if (token === state.token) return;
		state.token = token;
		state.loaded = false;
		state.loading = null;
		state.checking = false;
		state.invites = [];
		state.created = [];
		state.access = false;
		host.style.display = 'none';
		close();
		render();
		if (token) checkAccess();
	}

	els.fab.addEventListener('click', function () {
		if (els.panel.hidden) open(); else close();
	});
	els.close.addEventListener('click', close);
	els.refresh.addEventListener('click', function () {
		load(true).then(function (ok) {
			if (ok && !els.panel.hidden) setStatus('Обновлено', 'ok');
		});
	});
	els.create.addEventListener('click', create);
	els.tabs.addEventListener('click', function (event) {
		var button = event.target && event.target.closest ? event.target.closest('button[data-filter]') : null;
		if (!button) return;
		state.filter = button.getAttribute('data-filter');
		resetConfirm();
		var buttons = els.tabs.querySelectorAll('button[data-filter]');
		for (var i = 0; i < buttons.length; i += 1) {
			buttons[i].classList.toggle('active', buttons[i] === button);
		}
		renderList();
	});

	function mount() {
		if (!document.body) {
			setTimeout(mount, 200);
			return;
		}
		if (!document.getElementById('stoat-invites')) document.body.appendChild(host);
		syncToken();
		setInterval(syncToken, 1000);
		// Retry even while hidden: a transient API error at login must not keep
		// the button away until the next reload.
		setInterval(function () {
			if (state.token) checkAccess();
		}, 60000);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', mount);
	} else {
		mount();
	}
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

// Compose the revision instead of replacing it: the other patches put their own
// tags there, and dropping them would make the service worker re-download
// already-cached bundles.
function tagged(revision) {
  const base = !revision || revision === "null" ? "" : revision;
  return base.split("+").includes(TAG) ? base : base ? `${base}+${TAG}` : TAG;
}

if (changed.length === 0) {
  console.log("invites patch: bundles already patched, nothing to do");
} else {
  let sw = fs.readFileSync(swFile, "utf8");
  let bumped = 0;

  for (const name of changed) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    sw = sw.replace(
      new RegExp(`"revision":(null|"[^"]*"),("url":"assets/${escaped}(?:\\?[^"]*)?")`, "g"),
      (_m, revision, urlEntry) => {
        bumped += 1;
        const value = tagged(revision && revision !== "null" ? revision.slice(1, -1) : "");
        return `"revision":"${value}",${urlEntry}`;
      },
    );
  }

  if (bumped === 0) {
    console.log("invites patch: WARNING found no matching service worker entries");
  } else {
    fs.writeFileSync(swFile, sw);
    console.log(`invites patch: ${changed.join(", ")}; service worker revisions bumped: ${bumped}`);
  }
}
