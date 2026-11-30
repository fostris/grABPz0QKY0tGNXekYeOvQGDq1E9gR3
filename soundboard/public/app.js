const BASE = '/soundboard';
const SOUNDBOARD_LAST_CHANNEL = 'soundboard.channel';

const $ = (selector) => document.querySelector(selector);

const el = {
  channel: $('#channel'),
  controls: $('#controls'),
  sounds: $('#sounds'),
  login: $('#login'),
  state: $('#state'),
  dot: $('#botDot'),
  botState: $('#botState'),
  reload: $('#reload'),
  subtitle: $('#subtitle'),
  hint: $('#hint'),
  toast: $('#toast'),
  upload: $('#upload'),
  file: $('#file'),
  voiceNote: $('#voiceNote'),
  edit: $('#edit'),
  modal: $('#modal'),
  modalTitle: $('#modalTitle'),
  mName: $('#mName'),
  mEmoji: $('#mEmoji'),
  mDelete: $('#mDelete'),
  mCancel: $('#mCancel'),
  mSave: $('#mSave'),
  mVolume: $('#mVolume'),
  mVolumeOut: $('#mVolumeOut'),
  mPreview: $('#mPreview'),
  master: $('#masterVolume'),
  masterOut: $('#masterVolumeOut'),
};

function getToken() {
  try {
    const raw = localStorage.getItem('auth');
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return parsed?.session?.token || parsed?.token || '';
  } catch {
    return '';
  }
}

const token = getToken();
const state = {
  soundboard: null,
  channels: [],
  currentChannel: '',
  voiceChannelId: null,
  statusTimer: null,
  voiceTimer: null,
  events: null,
  lastStatus: null,
  uploading: false,
  editing: false,
  editingSound: null,
  deleteArmed: false,
  deleteTimer: null,
};

async function api(path, { method = 'GET', body, raw, headers: extra, auth = false } = {}) {
  const headers = { ...(extra || {}) };
  if (auth && token) headers['X-Session-Token'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(BASE + path, {
    method,
    headers,
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    // ignore non-JSON error bodies
  }

  if (!response.ok) {
    const error = new Error(data.error || `Ошибка ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

let toastTimer = null;
function toast(message, kind = '') {
  el.toast.textContent = message;
  el.toast.className = `toast show ${kind}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.className = 'toast';
  }, 2600);
}

function volumeValue() {
  const value = Number(el.mVolume.value);
  return Number.isFinite(value) ? value : 100;
}

function renderVolume() {
  el.mVolumeOut.textContent = `${volumeValue()}%`;
}

// The shared slider applies to every sound at once; the per-sound slider in
// the editor stays relative to this level.
function masterValue() {
  const value = Number(el.master.value);
  return Number.isFinite(value) ? value : 100;
}

function renderMaster() {
  el.masterOut.textContent = `${masterValue()}%`;
}

function applyMaster(volume) {
  const value = Number(volume);
  if (!Number.isFinite(value)) return;
  if (document.activeElement !== el.master) {
    el.master.value = String(value);
    renderMaster();
  }
}

async function saveMaster() {
  const volume = masterValue();
  el.master.disabled = true;
  try {
    const data = await api('/api/settings', {
      method: 'POST',
      auth: true,
      body: { volume },
    });
    applySounds(data.sounds);
    applyMaster(data.masterVolume);
    renderMaster();
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message, 'err');
  } finally {
    el.master.disabled = false;
  }
}

let previewAudio = null;
let previewObjectUrl = '';

function stopPreview() {
  if (previewAudio) {
    previewAudio.pause();
    previewAudio.src = '';
    previewAudio = null;
  }
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = '';
  }
  el.mPreview.textContent = '▶ Прослушать';
}

async function previewSound() {
  const sound = state.editingSound;
  if (!sound) return;

  stopPreview();
  el.mPreview.disabled = true;
  el.mPreview.textContent = 'Загружаю…';
  try {
    // The endpoint needs the session token and <audio src> cannot send a
    // header, so fetch the clip and play it from a blob URL.
    const response = await fetch(
      `${BASE}/api/preview?id=${encodeURIComponent(sound.id)}&volume=${volumeValue()}`,
      { headers: { 'X-Session-Token': token } },
    );
    if (!response.ok) {
      let message = `Ошибка ${response.status}`;
      try {
        const data = await response.json();
        if (data && data.error) message = data.error;
      } catch {
        // the body was not JSON
      }
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }

    const blob = await response.blob();
    previewObjectUrl = URL.createObjectURL(blob);
    const audio = new Audio(previewObjectUrl);
    previewAudio = audio;
    audio.addEventListener('ended', stopPreview, { once: true });
    await audio.play();
    el.mPreview.textContent = '■ Остановить';
  } catch (error) {
    stopPreview();
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message || 'Не удалось прослушать звук', 'err');
  } finally {
    el.mPreview.disabled = false;
  }
}

function showLogin() {
  el.login.hidden = false;
  el.controls.hidden = true;
  el.voiceNote.hidden = true;
  el.sounds.innerHTML = '';
  el.botState.textContent = 'Не авторизован';
}

function groupTitle(group) {
  if (group === 'builtin') return 'Встроенные';
  if (group === 'custom') return 'Свои звуки';
  return group;
}

const GROUP_ORDER = { builtin: 0, custom: 1 };

// Sounds may only be played into the channel the member is sitting in.
function canPlay() {
  return Boolean(
    state.voiceChannelId
      && state.channels.some((channel) => channel.id === state.voiceChannelId),
  );
}

function renderChannels() {
  const { channels } = state;
  el.channel.innerHTML = '';

  if (!channels.length) {
    const option = document.createElement('option');
    option.textContent = 'Нет доступных голосовых каналов';
    option.value = '';
    el.channel.append(option);
    el.channel.disabled = true;
    return;
  }

  el.channel.disabled = false;
  const byServer = new Map();
  for (const channel of channels) {
    if (!byServer.has(channel.serverId)) {
      byServer.set(channel.serverId, { name: channel.serverName, items: [] });
    }
    byServer.get(channel.serverId).items.push(channel);
  }

  const inVoice = state.voiceChannelId;
  const ownChannel = channels.some((channel) => channel.id === inVoice) ? inVoice : '';

  for (const { name, items } of byServer.values()) {
    const group = document.createElement('optgroup');
    group.label = name;
    for (const channel of items) {
      const option = document.createElement('option');
      option.value = channel.id;
      let title = channel.name;
      if (ownChannel) {
        option.disabled = channel.id !== ownChannel;
        title += channel.id === ownChannel ? ' — вы здесь' : ' — вы не в канале';
      } else if (inVoice) {
        option.disabled = true;
        title += ' — вы в другом канале';
      }
      option.textContent = title;
      group.append(option);
    }
    el.channel.append(group);
  }

  const saved = localStorage.getItem(SOUNDBOARD_LAST_CHANNEL);
  const preferred = state.soundboard?.defaultChannelId;
  const pick = (id) => channels.some((channel) => channel.id === id);
  state.currentChannel = ownChannel
    || (pick(saved) ? saved : pick(preferred) ? preferred : channels[0].id);
  el.channel.value = state.currentChannel;
}

function renderSounds() {
  const sounds = state.soundboard?.sounds || [];
  const playable = canPlay();
  el.sounds.innerHTML = '';
  el.sounds.classList.toggle('editing', state.editing);
  el.edit.classList.toggle('active', state.editing);

  if (!sounds.length) {
    el.sounds.innerHTML = '<div class="empty">Звуков пока нет. Добавьте файл кнопкой ＋ или положите его в папку <code>soundboard/sounds</code> на сервере.</div>';
    return;
  }

  const groups = new Map();
  for (const sound of sounds) {
    if (!groups.has(sound.group)) groups.set(sound.group, []);
    groups.get(sound.group).push(sound);
  }

  const ordered = [...groups.entries()].sort((a, b) => {
    const ao = GROUP_ORDER[a[0]] ?? 10;
    const bo = GROUP_ORDER[b[0]] ?? 10;
    return ao - bo || a[0].localeCompare(b[0], 'ru');
  });

  for (const [group, items] of ordered) {
    const section = document.createElement('section');
    section.className = 'group';

    const title = document.createElement('h2');
    title.textContent = groupTitle(group);
    section.append(title);

    const grid = document.createElement('div');
    grid.className = 'grid';

    for (const sound of items) {
      const button = document.createElement('button');
      button.className = `sound${playable ? '' : ' blocked'}`;
      button.type = 'button';
      button.dataset.soundId = sound.id;
      button.title = state.editing
        ? `Изменить: ${sound.name}`
        : playable ? sound.name : 'Зайдите в голосовой канал (ПКМ — изменить)';

      const emoji = document.createElement('span');
      emoji.className = 'emoji';
      emoji.textContent = sound.emoji || '🔊';

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = sound.name;

      const bars = document.createElement('span');
      bars.className = 'bars';
      bars.innerHTML = '<i></i><i></i><i></i>';

      button.append(emoji, name, bars);
      button.addEventListener('click', (event) => {
        if (state.editing) openEditor(sound);
        else playSound(sound, button, event);
      });
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        openEditor(sound);
      });
      grid.append(button);
    }

    section.append(grid);
    el.sounds.append(section);
  }
}

function renderVoiceNote() {
  if (!token) return;

  if (!state.voiceChannelId) {
    el.voiceNote.hidden = false;
    el.voiceNote.className = 'voice-note warn';
    el.voiceNote.textContent = 'Вы не в голосовом канале. Зайдите в канал, чтобы включать звуки — добавлять новые можно и без этого.';
    return;
  }

  if (!canPlay()) {
    el.voiceNote.hidden = false;
    el.voiceNote.className = 'voice-note warn';
    el.voiceNote.textContent = 'Вы в голосовом канале другого сервера. Играть можно только в каналах этого сервера.';
    return;
  }

  el.voiceNote.hidden = true;
}

function updateVoiceUi() {
  renderChannels();
  renderVoiceNote();
  renderSounds();
}

async function playSound(sound, button, event) {
  if (!canPlay()) {
    toast('Сначала зайдите в голосовой канал', 'err');
    return;
  }

  const rect = button.getBoundingClientRect();
  const x = event?.clientX ? event.clientX - rect.left : rect.width / 2;
  button.style.setProperty('--x', `${x}px`);

  button.disabled = true;
  button.classList.add('playing');

  try {
    await api('/api/play', {
      method: 'POST',
      auth: true,
      body: { channelId: state.currentChannel, soundId: sound.id },
    });
    toast(`${sound.emoji || '🔊'} ${sound.name}`, 'ok');
    pollStatus();
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message, 'err');
  } finally {
    setTimeout(() => {
      button.classList.remove('playing');
    }, 550);
  }
}

function setBotState(text, online) {
  el.botState.textContent = text;
  el.state.classList.toggle('online', Boolean(online));
}

function renderStatus() {
  const current = state.currentChannel;
  const entry = state.lastStatus?.channels?.find((channel) => channel.id === current);

  if (!current) {
    setBotState('Нет канала', false);
    return;
  }
  if (!entry) {
    setBotState('Бот не в канале', false);
    return;
  }
  if (entry.playing) {
    setBotState(entry.queued ? `Играет (в очереди ${entry.queued})` : 'Играет', true);
    return;
  }
  setBotState(entry.queued ? `В канале (в очереди ${entry.queued})` : 'Бот в канале', true);
}

async function pollStatus() {
  try {
    state.lastStatus = await api('/api/status', { auth: true });
  } catch {
    state.lastStatus = null;
  }
  renderStatus();
}

async function pollVoice() {
  if (!token) return;
  try {
    const data = await api('/api/voice', { auth: true });
    const next = data.channelId || null;
    if (next === state.voiceChannelId) return;
    state.voiceChannelId = next;
    updateVoiceUi();
  } catch {
    // keep the last known state
  }
}

let eventsRetry = null;

function closeEvents() {
  if (state.events) {
    state.events.close();
    state.events = null;
  }
}

function scheduleEventsReconnect() {
  if (eventsRetry) return;
  eventsRetry = setTimeout(() => {
    eventsRetry = null;
    connectEvents();
  }, 5000);
}

async function connectEvents() {
  closeEvents();
  if (!('EventSource' in window) || !token) return;

  // EventSource cannot send headers, so the server hands out a short-lived
  // ticket and the stream itself carries no session token.
  let ticket = '';
  try {
    ({ ticket } = await api('/api/events/ticket', { auth: true }));
  } catch {
    scheduleEventsReconnect();
    return;
  }
  if (!ticket) {
    scheduleEventsReconnect();
    return;
  }

  const events = new EventSource(`${BASE}/api/events?ticket=${encodeURIComponent(ticket)}`);
  state.events = events;

  events.addEventListener('sounds', (event) => {
    try {
      const data = JSON.parse(event.data);
      if (!state.soundboard || !Array.isArray(data.sounds)) return;
      state.soundboard.sounds = data.sounds;
      renderSounds();
    } catch {
      // ignore malformed events
    }
  });

  events.addEventListener('settings', (event) => {
    try {
      const data = JSON.parse(event.data);
      if (typeof data.masterVolume !== 'number') return;
      if (state.soundboard) state.soundboard.masterVolume = data.masterVolume;
      applyMaster(data.masterVolume);
    } catch {
      // ignore malformed events
    }
  });

  // The ticket expires after two minutes, so a dropped stream must come back
  // with a fresh one instead of letting EventSource re-use the old URL.
  events.addEventListener('error', () => {
    closeEvents();
    scheduleEventsReconnect();
  });
}

async function uploadFile(file) {
  if (!file) return;

  const maxMb = state.soundboard?.maxUploadMb || 25;
  if (file.size > maxMb * 1024 * 1024) {
    toast(`Файл больше ${maxMb} МБ`, 'err');
    return;
  }

  state.uploading = true;
  el.upload.classList.add('busy');
  toast(`Загружаю ${file.name}…`);

  try {
    const data = await api('/api/sounds', {
      method: 'POST',
      auth: true,
      raw: file,
      headers: { 'X-Filename': encodeURIComponent(file.name) },
    });
    if (state.soundboard && Array.isArray(data.sounds)) {
      state.soundboard.sounds = data.sounds;
      renderSounds();
    }
    toast(`Добавлено: ${data.sound?.name || file.name}`, 'ok');
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message, 'err');
  } finally {
    state.uploading = false;
    el.upload.classList.remove('busy');
    el.file.value = '';
  }
}

function applySounds(list) {
  if (!state.soundboard || !Array.isArray(list)) return;
  state.soundboard.sounds = list;
  renderSounds();
}

function openEditor(sound) {
  state.editingSound = sound;
  state.deleteArmed = false;
  if (state.deleteTimer) {
    clearTimeout(state.deleteTimer);
    state.deleteTimer = null;
  }
  stopPreview();

  el.modalTitle.textContent = sound.group === 'builtin' ? 'Встроенный звук' : 'Свой звук';
  el.mName.value = sound.name || '';
  el.mEmoji.value = sound.emoji || '';
  el.mVolume.value = String(Number.isFinite(sound.volume) ? sound.volume : 100);
  renderVolume();
  el.mDelete.hidden = false;
  el.mDelete.textContent = 'Удалить';
  el.mDelete.classList.remove('armed');
  el.mDelete.disabled = false;
  el.mSave.disabled = false;
  el.modal.hidden = false;
  setTimeout(() => {
    el.mName.focus();
    el.mName.select();
  }, 0);
}

function closeEditor() {
  stopPreview();
  el.modal.hidden = true;
  state.editingSound = null;
  state.deleteArmed = false;
  if (state.deleteTimer) {
    clearTimeout(state.deleteTimer);
    state.deleteTimer = null;
  }
  el.mDelete.textContent = 'Удалить';
  el.mDelete.classList.remove('armed');
}

async function saveEditor() {
  const sound = state.editingSound;
  if (!sound) return;

  const name = el.mName.value.trim();
  const emoji = el.mEmoji.value.trim();
  if (!name && !emoji) {
    toast('Укажите название или смайлик', 'err');
    return;
  }

  el.mSave.disabled = true;
  try {
    const data = await api('/api/sounds/update', {
      method: 'POST',
      auth: true,
      body: { id: sound.id, name, emoji, volume: volumeValue() },
    });
    applySounds(data.sounds);
    closeEditor();
    toast(`Сохранено: ${data.sound?.name || name}`, 'ok');
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message, 'err');
  } finally {
    el.mSave.disabled = false;
  }
}

async function deleteEditor() {
  const sound = state.editingSound;
  if (!sound) return;

  if (!state.deleteArmed) {
    state.deleteArmed = true;
    el.mDelete.textContent = 'Точно удалить?';
    el.mDelete.classList.add('armed');
    state.deleteTimer = setTimeout(() => {
      state.deleteArmed = false;
      state.deleteTimer = null;
      el.mDelete.textContent = 'Удалить';
      el.mDelete.classList.remove('armed');
    }, 3000);
    return;
  }

  el.mDelete.disabled = true;
  try {
    const data = await api('/api/sounds/delete', {
      method: 'POST',
      auth: true,
      body: { id: sound.id },
    });
    applySounds(data.sounds);
    closeEditor();
    toast('Звук удалён', 'ok');
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message, 'err');
  } finally {
    el.mDelete.disabled = false;
  }
}

async function loadAll() {
  if (!token) {
    showLogin();
    return;
  }

  el.login.hidden = true;
  el.controls.hidden = false;
  el.reload.classList.add('spin');
  setTimeout(() => el.reload.classList.remove('spin'), 350);

  try {
    const [soundboard, channels] = await Promise.all([
      api('/api/config'),
      api('/api/channels', { auth: true }),
    ]);

    state.soundboard = soundboard;
    state.channels = channels.channels || [];
    state.voiceChannelId = channels.voiceChannelId || null;
    if (typeof soundboard.masterVolume === 'number') {
      el.master.value = String(soundboard.masterVolume);
    }
    renderMaster();
    updateVoiceUi();
    pollStatus();
    startLoops();
    connectEvents();

    const name = channels.me?.username;
    el.subtitle.textContent = name
      ? `${name}, звуки слышат все в голосовом канале`
      : 'Звуки слышат все в голосовом канале';
    el.hint.textContent = 'Звук играет только в том канале, где вы сидите';

    if (!state.channels.length) {
      el.sounds.innerHTML = '<div class="empty">Нет доступных каналов. Проверьте, что бот «Soundboard» добавлен в сервер и что в нём есть каналы.</div>';
      el.voiceNote.hidden = true;
    }
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      return;
    }
    toast(error.message, 'err');
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = `Не удалось загрузить саундборд: ${error.message}`;
    el.sounds.replaceChildren(empty);
  }
}

function startLoops() {
  if (state.statusTimer) clearInterval(state.statusTimer);
  state.statusTimer = setInterval(() => {
    if (document.visibilityState === 'visible') pollStatus();
  }, 4000);

  if (state.voiceTimer) clearInterval(state.voiceTimer);
  state.voiceTimer = setInterval(() => {
    if (document.visibilityState === 'visible') pollVoice();
  }, 5000);
}

el.channel.addEventListener('change', () => {
  state.currentChannel = el.channel.value;
  localStorage.setItem(SOUNDBOARD_LAST_CHANNEL, state.currentChannel);
  pollStatus();
});

el.reload.addEventListener('click', () => {
  loadAll().catch((error) => toast(error.message, 'err'));
});

el.edit.addEventListener('click', () => {
  state.editing = !state.editing;
  renderSounds();
  if (state.editing) toast('Кликните по звуку, чтобы изменить название, смайлик, громкость или удалить его');
});

el.mCancel.addEventListener('click', closeEditor);
el.mSave.addEventListener('click', () => {
  saveEditor();
});
el.mDelete.addEventListener('click', () => {
  deleteEditor();
});
el.mVolume.addEventListener('input', renderVolume);
el.mVolume.addEventListener('change', stopPreview);
el.master.addEventListener('input', renderMaster);
el.master.addEventListener('change', () => {
  saveMaster();
});
el.mPreview.addEventListener('click', () => {
  if (previewAudio) stopPreview();
  else previewSound();
});
el.modal.addEventListener('click', (event) => {
  if (event.target === el.modal) closeEditor();
});
el.mName.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') saveEditor();
});
el.mEmoji.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') saveEditor();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!el.modal.hidden) closeEditor();
});

el.upload.addEventListener('click', () => {
  if (state.uploading) return;
  el.file.click();
});

el.file.addEventListener('change', () => {
  uploadFile(el.file.files?.[0]);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && token) pollVoice();
});

window.addEventListener('storage', (event) => {
  if (event.key === 'auth') location.reload();
});

loadAll();
