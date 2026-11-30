// Participant roster for the AviaClient overlay window.
//
// This script is served from our domain and injected into index.html by
// overlay-patch.js. It wraps window.WebSocket *before* the app bundle runs and
// observes the gateway traffic the client already receives (Ready, voice and
// user events), so the overlay needs no second session and no extra API polls.
//
// Only the desktop client can show the overlay: the preload there exposes
// `window.native.overlayPush`. In a browser the script installs nothing and
// returns immediately.
//
// The state is pushed through the preload bridge to the main process, which
// owns the frameless always-on-top window (see AviaClient/scripts/overlay).

(function () {
	'use strict';

	if (window.__aviaOverlayClient) return;
	window.__aviaOverlayClient = true;

	var bridge = window.native;
	if (!bridge || typeof bridge.overlayPush !== 'function') return;

	var PUSH_DELAY = 80;

	var autumn = null;
	var users = Object.create(null);
	var voice = Object.create(null); // channel id -> { order: [user id], state: { id: flags } }
	var fetching = Object.create(null);
	var authSelfId = readSessionUserId();
	var selfId = authSelfId;
	var timer = null;
	var lastSent = '';
	var configPromise = null;

	function readToken() {
		try {
			var raw = localStorage.getItem('auth');
			var auth = raw && JSON.parse(raw);
			var session = auth && (auth.session || auth);
			return (session && session.token) || '';
		} catch (error) {
			return '';
		}
	}

	function readSessionUserId() {
		try {
			var raw = localStorage.getItem('auth');
			var auth = raw && JSON.parse(raw);
			var session = auth && (auth.session || auth);
			if (!session) return null;
			return session.user_id || session.userId || (session.user && session.user.id) || null;
		} catch (error) {
			return null;
		}
	}

	function loadConfig() {
		if (configPromise) return configPromise;
		configPromise = fetch('/api/', { credentials: 'same-origin' })
			.then(function (response) {
				return response.ok ? response.json() : null;
			})
			.then(function (config) {
				var url =
					config && config.features && config.features.autumn && config.features.autumn.url;
				autumn = url || location.origin + '/autumn';
			})
			.catch(function () {
				autumn = location.origin + '/autumn';
			})
			.then(function () {
				schedule();
			});
		return configPromise;
	}

	function record(id) {
		if (!users[id]) users[id] = { username: '', displayName: '', avatar: null };
		return users[id];
	}

	function mergeUser(user) {
		if (!user) return;
		var id = user._id || user.id;
		if (!id) return;
		var record_ = record(id);
		if (typeof user.username === 'string') record_.username = user.username;
		if (user.display_name !== undefined) record_.displayName = user.display_name || '';
		if (user.avatar !== undefined) record_.avatar = user.avatar || null;
		if (user.relationship === 'User') selfId = id;
	}

	function tokenHeaders() {
		var token = readToken();
		return token ? { 'x-session-token': token } : {};
	}

	// A participant can join a channel after their user object left the Ready
	// payload scope; ask the API once and cache the answer.
	function ensureUser(id) {
		if (!id || (users[id] && users[id].username)) return;
		if (fetching[id]) return;
		fetching[id] = true;
		fetch('/api/users/' + encodeURIComponent(id), { headers: tokenHeaders(), credentials: 'same-origin' })
			.then(function (response) {
				return response.ok ? response.json() : null;
			})
			.then(function (user) {
				if (user) {
					mergeUser(user);
					schedule();
				}
			})
			.catch(function () {})
			.then(function () {
				delete fetching[id];
			});
	}

	function flagsOf(state) {
		var flags = {};
		if (!state) return flags;
		if (typeof state.is_publishing === 'boolean') flags.publish = state.is_publishing;
		if (typeof state.is_receiving === 'boolean') flags.receive = state.is_receiving;
		if (typeof state.screensharing === 'boolean') flags.screen = state.screensharing;
		if (typeof state.camera === 'boolean') flags.cam = state.camera;
		return flags;
	}

	function channelOf(id) {
		if (!voice[id]) voice[id] = { order: [], state: Object.create(null) };
		return voice[id];
	}

	function join(channelId, userId, state) {
		if (!channelId || !userId) return;
		var channel = channelOf(channelId);
		if (!channel.state[userId]) channel.order.push(userId);
		channel.state[userId] = flagsOf(state);
		ensureUser(userId);
	}

	function leave(channelId, userId) {
		var channel = voice[channelId];
		if (!channel || !userId || !channel.state[userId]) return;
		delete channel.state[userId];
		var at = channel.order.indexOf(userId);
		if (at !== -1) channel.order.splice(at, 1);
	}

	function update(channelId, userId, state) {
		var channel = voice[channelId];
		if (!channel || !channel.state[userId]) return;
		var flags = channel.state[userId];
		var next = flagsOf(state);
		for (var key in next) flags[key] = next[key];
	}

	function reset() {
		users = Object.create(null);
		voice = Object.create(null);
		fetching = Object.create(null);
		selfId = authSelfId;
	}

	function onReady(message) {
		reset();
		if (message.users) {
			for (var i = 0; i < message.users.length; i += 1) mergeUser(message.users[i]);
		}
		if (message.voice_states) {
			for (var j = 0; j < message.voice_states.length; j += 1) {
				var channel = message.voice_states[j];
				var participants = (channel && channel.participants) || [];
				for (var k = 0; k < participants.length; k += 1) {
					var participant = participants[k];
					if (participant && participant.id) {
						join(channel.id, participant.id, participant);
					}
				}
			}
		}
		schedule();
	}

	function onMessage(message) {
		if (!message || !message.type) return;
		switch (message.type) {
			case 'Bulk':
				if (message.v) for (var i = 0; i < message.v.length; i += 1) onMessage(message.v[i]);
				return;
			case 'Ready':
				onReady(message);
				return;
			case 'UserUpdate': {
				var id = message.id;
				if (!id) return;
				mergeUser(Object.assign({ _id: id }, message.data || {}));
				if (message.clear && message.clear.indexOf('Avatar') !== -1) record(id).avatar = null;
				schedule();
				return;
			}
			case 'VoiceChannelJoin':
				join(message.id, message.state && message.state.id, message.state);
				schedule();
				return;
			case 'VoiceChannelLeave':
				leave(message.id, message.user);
				schedule();
				return;
			case 'UserVoiceStateUpdate':
				update(message.channel_id, message.id, message.data);
				schedule();
				return;
			default:
				return;
		}
	}

	function currentChannel() {
		if (!selfId) return null;
		for (var id in voice) {
			if (voice[id].state[selfId]) return id;
		}
		return null;
	}

	function avatarUrl(user) {
		var avatar = user && user.avatar;
		if (!avatar) return null;
		var id = avatar.id || avatar._id;
		var tag = avatar.tag;
		if (!id || !tag || !autumn) return null;
		return autumn.replace(/\/$/, '') + '/' + tag + '/' + id;
	}

	function nameOf(id) {
		var user = users[id];
		if (!user) return null;
		return user.displayName || user.username || null;
	}

	function snapshot() {
		var channelId = currentChannel();
		if (!channelId) return { channel: null, users: [] };
		var channel = voice[channelId];
		var list = [];
		for (var i = 0; i < channel.order.length; i += 1) {
			var id = channel.order[i];
			var flags = channel.state[id] || {};
			var user = users[id] || {};
			list.push({
				id: id,
				name: nameOf(id) || 'Участник',
				avatar: avatarUrl(user),
				mute: flags.publish === false,
				deaf: flags.receive === false,
				screen: flags.screen === true,
				cam: flags.cam === true,
			});
		}
		return { channel: channelId, users: list };
	}

	function push() {
		var payload = snapshot();
		var encoded;
		try {
			encoded = JSON.stringify(payload);
		} catch (error) {
			return;
		}
		if (encoded === lastSent) return;
		lastSent = encoded;
		try {
			bridge.overlayPush(payload);
		} catch (error) {}
	}

	function schedule() {
		if (timer) return;
		timer = setTimeout(function () {
			timer = null;
			push();
		}, PUSH_DELAY);
	}

	var NativeWebSocket = window.WebSocket;
	if (typeof NativeWebSocket === 'function') {
		var OverlayWebSocket = function (url, protocols) {
			var socket =
				protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
			try {
				socket.addEventListener('message', function (event) {
					if (typeof event.data !== 'string') return;
					var message;
					try {
						message = JSON.parse(event.data);
					} catch (error) {
						return;
					}
					try {
						onMessage(message);
					} catch (error) {}
				});
				socket.addEventListener('close', function () {
					reset();
					schedule();
				});
			} catch (error) {}
			return socket;
		};
		OverlayWebSocket.prototype = NativeWebSocket.prototype;
		try {
			Object.setPrototypeOf(OverlayWebSocket, NativeWebSocket);
		} catch (error) {}
		window.WebSocket = OverlayWebSocket;
	}

	loadConfig();
})();
