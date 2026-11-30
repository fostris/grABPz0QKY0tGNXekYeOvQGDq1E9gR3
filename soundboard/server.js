import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  Room,
  RoomEvent,
  AudioSource,
  LocalAudioTrack,
  AudioFrame,
  TrackSource,
} from '@livekit/rtc-node';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 8099);
const BASE = '/soundboard';
const API_URL = (process.env.API_URL || 'http://api:14702').replace(/\/+$/, '');
const LIVEKIT_URL = process.env.LIVEKIT_URL || 'ws://livekit:7880';
const REDIS_URL = process.env.REDIS_URL || 'redis://redis:6379';
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const BOT_USER_ID = process.env.BOT_USER_ID || '';
const SERVER_IDS = (process.env.SERVER_IDS || process.env.SERVER_ID || '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);
const SOUNDS_DIR = process.env.SOUNDS_DIR || '/sounds';
const CACHE_DIR = process.env.CACHE_DIR || '/cache';
const IDLE_MS = Number(process.env.IDLE_SECONDS || 60) * 1000;
const MAX_SECONDS = Number(process.env.MAX_SOUND_SECONDS || 15);
const MIN_INTERVAL_MS = Number(process.env.MIN_INTERVAL_MS || 1500);
const MAX_QUEUED = Number(process.env.MAX_QUEUED || 8);
const MAX_UPLOAD_BYTES = Math.round(Number(process.env.MAX_UPLOAD_MB || 25) * 1024 * 1024);
// Abuse guards. The board is reachable from the internet and one preview
// spawns ffmpeg, so a single `while true; curl` could otherwise take every
// core. All limits are per process and reset on restart.
const MAX_CONVERSIONS = Math.max(1, Number(process.env.MAX_CONVERSIONS || 2));
const MAX_PENDING_CONVERSIONS = Math.max(1, Number(process.env.MAX_PENDING_CONVERSIONS || 24));
const MAX_SOUNDS = Math.max(1, Number(process.env.MAX_SOUNDS || 300));
const MAX_SOUNDS_MB = Math.max(1, Number(process.env.MAX_SOUNDS_TOTAL_MB || 500));
const MAX_SSE_CLIENTS = Math.max(1, Number(process.env.MAX_SSE_CLIENTS || 64));
const MAX_SSE_PER_IP = Math.max(1, Number(process.env.MAX_SSE_PER_IP || 8));
const FRAME_SAMPLES = 960; // 20 ms at 48 kHz
const FRAME_MS = (FRAME_SAMPLES / 48000) * 1000;
const LEAD_MS = 60; // pre-buffer so the source never runs dry between frames
const CACHE_VERSION = 'a5';
const TARGET_RMS_DB = Number(process.env.TARGET_RMS_DB || -20);
const TARGET_PEAK_DB = -1.5;
const MAX_GAIN_DB = 30;

// Per-sound and shared volume, in percent of the normalised level: 0 is
// silence, 100 keeps the automatic loudness matching. Above 100 is not
// offered, so the converted peak can never pass the ceiling.
const MIN_VOLUME = 0;
const MAX_VOLUME = 100;
const DEFAULT_VOLUME = 100;

const AUDIO_EXT = new Set([
  '.mp3', '.ogg', '.oga', '.opus', '.wav', '.flac', '.m4a', '.aac', '.webm',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// The converted sounds are raw s16le 48 kHz mono; a 44-byte WAV header lets
// the browser play them back for the editor preview.
function wavHeader(dataSize) {
  const channels = 1;
  const sampleRate = 48000;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return header;
}

const log = (...args) => console.log(new Date().toISOString(), ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------------------------- LiveKit auth

// The bot does not go through POST /channels/:id/join_call any more: that
// creates a voice state, a "call started" message and a participant entry, so
// everyone sees the bot sitting in the channel. Instead the service signs its
// own LiveKit token and publishes straight into the channel's room. Stoat never
// learns about the participant, while the client still subscribes to its audio.
// The key/secret are the ones livekit.yml already uses (mounted read-only).
function readLiveKitKeys() {
  const file = process.env.LIVEKIT_CONFIG || '/etc/livekit.yml';
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const block = /(^|\n)keys:[ \t]*\n((?:[ \t]+[^\n]*\n?)+)/.exec(raw);
    if (!block) return {};
    for (const line of block[2].split('\n')) {
      const match = /^[ \t]+(["']?)([^"'#\s]+)\1[ \t]*:[ \t]*(["']?)([^"'#\s]+)\3/.exec(line);
      if (match) return { key: match[2], secret: match[4] };
    }
  } catch (error) {
    log(`cannot read LiveKit keys from ${file}: ${error.message}`);
  }
  return {};
}

const liveKitConfigKeys = readLiveKitKeys();
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || liveKitConfigKeys.key || '';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || liveKitConfigKeys.secret || '';

const base64url = (value) => Buffer.from(value).toString('base64url');

function liveKitToken({ room, identity, name }) {
  if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
    throw new HttpError(500, 'Не настроены ключи LiveKit: смонтируйте livekit.yml или задайте LIVEKIT_API_KEY/LIVEKIT_API_SECRET');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    iss: LIVEKIT_API_KEY,
    sub: identity,
    nbf: now - 10,
    exp: now + 600,
    name,
    video: {
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: false,
      canPublishData: false,
    },
  }));
  const signature = crypto
    .createHmac('sha256', LIVEKIT_API_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

// ------------------------------------------------------------------ Redis
//
// Voice membership lives in Redis as vc_members:<channel id> sets, written by
// the API on join_call and cleaned up when the call ends. Reading it here is
// the cheapest and most accurate way to know whether a user is really sitting
// in a channel. A tiny RESP client avoids adding a dependency to the image.

const redisTarget = (() => {
  try {
    const url = new URL(REDIS_URL);
    return {
      host: url.hostname || 'redis',
      port: Number(url.port || 6379),
      password: url.password ? decodeURIComponent(url.password) : '',
    };
  } catch {
    return { host: 'redis', port: 6379, password: '' };
  }
})();

let redisSocket = null;
let redisConnectPromise = null;
let redisBuffer = Buffer.alloc(0);
const redisPending = [];

function redisReset(error) {
  if (redisSocket) {
    const socket = redisSocket;
    redisSocket = null;
    socket.removeAllListeners();
    socket.destroy();
  }
  redisBuffer = Buffer.alloc(0);
  const reason = error || new Error('соединение с Redis закрыто');
  while (redisPending.length) {
    const entry = redisPending.shift();
    clearTimeout(entry.timer);
    entry.reject(reason);
  }
}

function parseResp(buffer, start = 0) {
  if (start >= buffer.length) return null;
  const lineEnd = buffer.indexOf('\r\n', start);
  if (lineEnd === -1) return null;
  const prefix = String.fromCharCode(buffer[start]);
  const line = buffer.subarray(start + 1, lineEnd).toString('utf8');

  if (prefix === '+') return { value: line, next: lineEnd + 2 };
  if (prefix === '-') return { error: line, next: lineEnd + 2 };
  if (prefix === ':') return { value: Number(line), next: lineEnd + 2 };

  if (prefix === '$') {
    const length = Number(line);
    if (length === -1) return { value: null, next: lineEnd + 2 };
    const from = lineEnd + 2;
    if (buffer.length < from + length + 2) return null;
    return { value: buffer.subarray(from, from + length).toString('utf8'), next: from + length + 2 };
  }

  if (prefix === '*') {
    const count = Number(line);
    if (count === -1) return { value: null, next: lineEnd + 2 };
    const items = [];
    let at = lineEnd + 2;
    for (let i = 0; i < count; i += 1) {
      const item = parseResp(buffer, at);
      if (!item) return null;
      if (item.error) return item;
      items.push(item.value);
      at = item.next;
    }
    return { value: items, next: at };
  }

  throw new Error(`непонятный ответ Redis: ${JSON.stringify(line.slice(0, 40))}`);
}

function redisOnData(chunk) {
  redisBuffer = Buffer.concat([redisBuffer, chunk]);
  try {
    for (;;) {
      const parsed = parseResp(redisBuffer);
      if (!parsed) return;
      redisBuffer = redisBuffer.subarray(parsed.next);
      const entry = redisPending.shift();
      if (!entry) continue;
      clearTimeout(entry.timer);
      if (parsed.error) entry.reject(new Error(`Redis: ${parsed.error}`));
      else entry.resolve(parsed.value);
    }
  } catch (error) {
    redisReset(error);
  }
}

function redisConnect() {
  if (redisSocket) return Promise.resolve();
  if (redisConnectPromise) return redisConnectPromise;

  redisConnectPromise = new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: redisTarget.host, port: redisTarget.port });
    socket.setNoDelay(true);

    const fail = (error) => {
      socket.destroy();
      redisConnectPromise = null;
      reject(new Error(`Redis недоступен: ${error.message}`));
    };

    const timer = setTimeout(() => fail(new Error('таймаут подключения')), 2000);

    socket.once('connect', () => {
      clearTimeout(timer);
      socket.removeListener('error', fail);
      socket.on('error', (error) => {
        log(`redis error: ${error.message}`);
        redisReset(error);
      });
      socket.on('close', () => redisReset());
      socket.on('data', (chunk) => redisOnData(chunk));
      redisSocket = socket;
      redisConnectPromise = null;
      if (redisTarget.password) {
        redisCommand('AUTH', redisTarget.password).catch(() => {});
      }
      resolve();
    });

    socket.once('error', fail);
  });

  return redisConnectPromise;
}

function redisCommand(...args) {
  return redisConnect().then(() => new Promise((resolve, reject) => {
    const payload = `*${args.length}\r\n${args.map((arg) => {
      const value = String(arg);
      return `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
    }).join('')}`;

    const entry = { resolve, reject };
    entry.timer = setTimeout(() => {
      const index = redisPending.indexOf(entry);
      if (index !== -1) redisPending.splice(index, 1);
      redisReset(new Error('таймаут Redis'));
      reject(new Error('таймаут Redis'));
    }, 2500);

    redisPending.push(entry);
    redisSocket.write(payload);
  }));
}

async function isUserInVoiceChannel(channelId, userId) {
  return (await redisCommand('SISMEMBER', `vc_members:${channelId}`, userId)) === 1;
}

// A user is in at most one room; find it by checking the (few) channel sets.
async function userVoiceChannel(userId) {
  const keys = await redisCommand('KEYS', 'vc_members:*');
  for (const key of Array.isArray(keys) ? keys : []) {
    if ((await redisCommand('SISMEMBER', key, userId)) === 1) {
      return String(key).slice('vc_members:'.length);
    }
  }
  return null;
}

async function requireVoiceChannel(channelId, userId) {
  let joined = false;
  try {
    joined = await isUserInVoiceChannel(channelId, userId);
  } catch (error) {
    log(`voice check failed: ${error.message}`);
    throw new HttpError(503, 'Не удалось проверить голосовой канал, попробуйте ещё раз');
  }
  if (!joined) throw new HttpError(403, 'Сначала зайдите в этот голосовой канал');
}

async function currentVoiceChannel(userId) {
  try {
    return await userVoiceChannel(userId);
  } catch (error) {
    log(`voice lookup failed: ${error.message}`);
    throw new HttpError(503, 'Не удалось проверить голосовой канал, попробуйте ещё раз');
  }
}

// ---------------------------------------------------------------- Stoat API

async function apiFetchOnce(pathname, { bot = false, token, method = 'GET', body } = {}) {
  const headers = {};
  if (bot) {
    headers['X-Bot-Token'] = BOT_TOKEN;
  } else if (token) {
    headers['X-Session-Token'] = token;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(API_URL + pathname, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new HttpError(502, `API недоступен: ${error.message}`);
  }

  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }

  if (!response.ok) {
    const type = data?.type || `HTTP ${response.status}`;
    const error = new HttpError(statusForApiError(type, response.status), apiErrorText(type));
    error.apiType = type;
    throw error;
  }

  return data;
}

// Stoat rate-limits per route and user (HTTP 429), and the soundboard makes
// several member/channel lookups per action. Retry GETs a couple of times
// before surfacing an error, so a short burst never looks like "not a member".
async function apiFetch(pathname, options = {}) {
  const attempts = (options.method || 'GET') === 'GET' ? 3 : 1;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await apiFetchOnce(pathname, options);
    } catch (error) {
      const transient = error.status === 429 || error.status >= 500;
      if (attempt + 1 >= attempts || !transient) throw error;
      await sleep(350 * (attempt + 1));
    }
  }
}

function statusForApiError(type, fallback) {
  switch (type) {
    case 'MissingPermission':
    case 'BotIsPrivate':
    case 'IsBot':
      return 403;
    case 'NotFound':
      return 404;
    case 'AlreadyConnected':
    case 'ReachedMaximumBots':
      return 409;
    case 'UnknownNode':
    case 'LiveKitUnavailable':
      return 503;
    default:
      return fallback >= 400 ? fallback : 502;
  }
}

function apiErrorText(type) {
  switch (type) {
    case 'MissingPermission':
      return 'У бота нет прав в этом канале (нужны Connect и Speak)';
    case 'AlreadyConnected':
      return 'Бот уже подключён к этому каналу, попробуйте через несколько секунд';
    case 'UnknownNode':
    case 'LiveKitUnavailable':
      return 'Голосовой сервер недоступен';
    case 'NotFound':
      return 'Канал или сервер не найден';
    default:
      return 'Ошибка Stoat API';
  }
}

// ---------------------------------------------------------------- Sounds

let soundCache = { at: 0, list: [], byId: new Map() };

async function walk(dir, prefix = '') {
  const files = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walk(full, rel));
    } else if (AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) {
      files.push({ rel, full });
    }
  }
  return files;
}

async function readMeta() {
  try {
    const raw = await fsp.readFile(path.join(SOUNDS_DIR, 'meta.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function humanize(id) {
  const base = id.split('/').pop().replace(/[-_]+/g, ' ').trim();
  return base ? base[0].toUpperCase() + base.slice(1) : id;
}

// Volume is stored in meta.json as an integer percentage. Anything missing or
// unreadable falls back to the automatic level.
function clampVolume(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_VOLUME;
  return Math.round(Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, n)));
}

// One volume for the whole board, also in percent. It lives next to the sounds
// (soundboard/sounds/settings.json on the host) instead of meta.json, so it
// survives rebuilds and can be edited by hand. The per-sound volume sits on
// top of it: the resulting level is sound.volume * volume / 10000.
const SETTINGS_FILE = path.join(SOUNDS_DIR, 'settings.json');
let settingsCache = { mtimeMs: -1, size: -1, volume: DEFAULT_VOLUME };

async function readSettings() {
  try {
    const stat = await fsp.stat(SETTINGS_FILE);
    if (stat.mtimeMs === settingsCache.mtimeMs && stat.size === settingsCache.size) {
      return { volume: settingsCache.volume };
    }
    const parsed = JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8'));
    const volume = clampVolume(parsed && parsed.volume);
    settingsCache = { mtimeMs: stat.mtimeMs, size: stat.size, volume };
    return { volume };
  } catch {
    // No file yet (or it was removed): the default level is in effect.
    return { volume: DEFAULT_VOLUME };
  }
}

async function writeSettings(settings) {
  const tmp = `${SETTINGS_FILE}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  await fsp.rename(tmp, SETTINGS_FILE);
  try {
    const stat = await fsp.stat(SETTINGS_FILE);
    settingsCache = { mtimeMs: stat.mtimeMs, size: stat.size, volume: settings.volume };
  } catch {
    settingsCache = { mtimeMs: -1, size: -1, volume: settings.volume };
  }
}

async function loadSounds(force = false) {
  if (!force && Date.now() - soundCache.at < 3000) return soundCache;

  const files = await walk(SOUNDS_DIR);
  const meta = await readMeta();
  const list = [];
  const byId = new Map();

  for (const file of files) {
    const id = file.rel.replace(/\.[^.]+$/, '').split(path.sep).join('/');
    if (!id) continue;
    const folder = id.includes('/') ? id.split('/')[0] : 'custom';
    const info = meta[id] && typeof meta[id] === 'object' ? meta[id] : {};
    const sound = {
      id,
      name: info.name || humanize(id),
      emoji: info.emoji || '🔊',
      group: info.group || folder,
      volume: clampVolume(info.volume),
      file: file.full,
      mtimeMs: 0,
      size: 0,
    };
    try {
      const stat = await fsp.stat(file.full);
      sound.mtimeMs = stat.mtimeMs;
      sound.size = stat.size;
    } catch {
      continue;
    }
    list.push(sound);
    byId.set(id, sound);
  }

  list.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name, 'ru'));

  soundCache = { at: Date.now(), list, byId };
  return soundCache;
}

// ------------------------------------------------------- Live updates (SSE)
//
// Dropping a file into ./soundboard/sounds on the host (or uploading it from
// the page) must show up for everyone without a reload. The page keeps an
// EventSource open; every change of the folder pushes the new list.

const sseClients = new Set();
const sseByIp = new Map();
let soundsSignature = '';
// Last shared volume sent to clients; used to broadcast only real changes.
let masterVolume = DEFAULT_VOLUME;

function broadcastSse(event, data) {
  if (!sseClients.size) return;
  const body = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(body);
    } catch {
      sseClients.delete(client);
    }
  }
}

function soundsSignatureOf(list) {
  return list
    .map((sound) => `${sound.id}:${sound.size}:${Math.round(sound.mtimeMs)}:${sound.name}:${sound.emoji}:${sound.volume}`)
    .join('|');
}

async function soundsPayload(force = false) {
  const { list } = await loadSounds(force);
  const { volume } = await readSettings();
  return {
    list,
    masterVolume: volume,
    sounds: await Promise.all(list.map((sound) => soundPayload(sound, volume))),
  };
}

async function refreshSounds({ force = false } = {}) {
  const { list, sounds, masterVolume: volume } = await soundsPayload(force);
  const signature = soundsSignatureOf(list);
  if (signature !== soundsSignature) {
    soundsSignature = signature;
    broadcastSse('sounds', { sounds });
    log(`sound list changed: ${sounds.length} sounds`);
  }

  // The shared volume can also be changed by editing settings.json directly,
  // so every refresh (including the 30-second poll) double-checks it.
  if (volume !== masterVolume) {
    masterVolume = volume;
    broadcastSse('settings', { masterVolume: volume });
    log(`master volume is now ${volume}%`);
  }
  return sounds;
}

let soundsRefreshTimer = null;

function scheduleSoundsRefresh() {
  if (soundsRefreshTimer) clearTimeout(soundsRefreshTimer);
  soundsRefreshTimer = setTimeout(() => {
    soundsRefreshTimer = null;
    refreshSounds().catch((error) => log(`sound refresh failed: ${error.message}`));
  }, 400);
}

const conversions = new Map();

// Two ffmpeg runs at a time keep the CPU usable for LiveKit; more requests
// wait their turn instead of spawning more processes. A slot is handed over
// directly to the next waiter, so the counter never has to go down and up.
let conversionsActive = 0;
const conversionWaiters = [];

function acquireConversionSlot() {
  if (conversionsActive < MAX_CONVERSIONS) {
    conversionsActive += 1;
    return Promise.resolve();
  }
  if (conversionWaiters.length >= MAX_PENDING_CONVERSIONS) {
    return Promise.reject(new HttpError(429, 'Слишком много конвертаций, попробуйте позже'));
  }
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject };
    entry.timer = setTimeout(() => {
      const index = conversionWaiters.indexOf(entry);
      if (index !== -1) conversionWaiters.splice(index, 1);
      reject(new HttpError(503, 'Конвертация занята, попробуйте позже'));
    }, 20000);
    conversionWaiters.push(entry);
  });
}

function releaseConversionSlot() {
  const next = conversionWaiters.shift();
  if (next) {
    clearTimeout(next.timer);
    next.resolve();
  } else {
    conversionsActive = Math.max(0, conversionsActive - 1);
  }
}

// All converted files belong to one shared volume. When it changes, every key
// changes too, so the old files are dead weight: drop them instead of letting
// the cache grow with one copy per slider position.
async function clearConversionCache() {
  try {
    const entries = await fsp.readdir(CACHE_DIR);
    await Promise.all(entries
      .filter((name) => name.endsWith('.pcm'))
      .map((name) => fsp.rm(path.join(CACHE_DIR, name), { force: true })));
  } catch {
    // cache volume may not exist yet
  }
}

function cacheKey(sound, master = DEFAULT_VOLUME) {
  return crypto
    .createHash('sha1')
    .update(`${CACHE_VERSION}|${TARGET_RMS_DB}|${sound.id}|${sound.size}|${Math.round(sound.mtimeMs)}|${sound.volume}|${master}`)
    .digest('hex');
}

// Mean and peak level of the source file in dBFS, or null when unmeasurable.
function measureLevels(file) {
  return new Promise((resolve) => {
    const ff = spawn('ffmpeg', [
      '-hide_banner', '-nostats',
      '-i', file,
      '-t', String(MAX_SECONDS),
      '-af', 'volumedetect',
      '-f', 'null', '-',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let stderr = '';
    ff.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    ff.on('error', () => resolve(null));
    ff.on('close', () => {
      const mean = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(stderr);
      const peak = /max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(stderr);
      if (!mean || !peak) return resolve(null);
      resolve({ mean: Number(mean[1]), peak: Number(peak[1]) });
    });
  });
}

async function toPcm(sound) {
  const { volume: master } = await readSettings();
  const key = cacheKey(sound, master);
  const out = path.join(CACHE_DIR, `${key}.pcm`);

  try {
    const stat = await fsp.stat(out);
    if (stat.size > 0) return out;
  } catch {
    // not cached yet
  }

  if (conversions.has(key)) return conversions.get(key);

  const job = (async () => {
    await acquireConversionSlot();
    try {
      await fsp.mkdir(CACHE_DIR, { recursive: true });
      const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;

      // Loudness, not peak: a sustained horn and a short bell should sit at a
      // similar perceived level. Aim for -20 dBFS RMS and never exceed
      // -1.5 dBFS peak, so meme sounds are audible without being painful.
      const levels = await measureLevels(sound.file);
      const normaliseGain = levels
        ? Math.max(0, Math.min(
          MAX_GAIN_DB,
          TARGET_RMS_DB - levels.mean,
          TARGET_PEAK_DB - levels.peak,
        ))
        : 0;
      // The two sliders are relative to that matched level: the per-sound one
      // in meta.json and the shared one in settings.json. Both are capped at
      // 100 %, so nothing can be pushed above the -1.5 dBFS ceiling; 0
      // produces real silence. The limiter stays only as a safety net if the
      // range grows.
      const factor = (sound.volume / 100) * (master / 100);
      const gain = factor > 0 ? normaliseGain + 20 * Math.log10(factor) : 0;
      const chain = factor <= 0
        ? 'volume=0'
        : `volume=${gain.toFixed(2)}dB${factor > 1 ? ',alimiter=limit=0.8414:level=0' : ''}`;
      const filters = ['-af', chain];

      await new Promise((resolve, reject) => {
        const ff = spawn('ffmpeg', [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-i', sound.file,
          '-t', String(MAX_SECONDS),
          ...filters,
          '-ac', '1',
          '-ar', '48000',
          '-f', 's16le',
          '-acodec', 'pcm_s16le',
          tmp,
        ], { stdio: ['ignore', 'ignore', 'pipe'] });

        let stderr = '';
        ff.stderr.on('data', (chunk) => {
          stderr += chunk.toString();
          if (stderr.length > 4000) stderr = stderr.slice(-4000);
        });
        ff.on('error', reject);
        ff.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().slice(0, 300)}`));
        });
      });
      await fsp.rename(tmp, out);
      const level = factor <= 0 ? '-inf' : `${gain >= 0 ? '+' : ''}${gain.toFixed(1)}`;
      log(`converted ${sound.id} -> ${path.basename(out)} (mean ${levels?.mean ?? '?'} dB, peak ${levels?.peak ?? '?'} dB, volume ${sound.volume}% x ${master}%, gain ${level} dB)`);
      return out;
    } finally {
      releaseConversionSlot();
    }
  })();

  conversions.set(key, job);
  try {
    return await job;
  } finally {
    conversions.delete(key);
  }
}

async function readPcm(sound) {
  const file = await toPcm(sound);
  const buffer = await fsp.readFile(file);
  if (buffer.byteOffset % 2 !== 0) {
    return new Int16Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  }
  return new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength >> 1);
}

async function soundPayload(sound, master = DEFAULT_VOLUME) {
  let cached = false;
  try {
    const stat = await fsp.stat(path.join(CACHE_DIR, `${cacheKey(sound, master)}.pcm`));
    cached = stat.size > 0;
  } catch {
    cached = false;
  }
  return { id: sound.id, name: sound.name, emoji: sound.emoji, group: sound.group, volume: sound.volume, cached };
}

// ---------------------------------------------------------------- Uploads
//
// Anyone in the server may add a sound, even while not sitting in a voice
// channel: uploading is deliberately independent of the playback permission.

function slugifyFilename(value) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function probeAudio(file) {
  return new Promise((resolve) => {
    const probe = spawn('ffprobe', [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_type',
      '-of', 'csv=p=0',
      file,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    probe.stdout.on('data', (chunk) => { output += chunk.toString(); });
    probe.on('error', () => resolve(false));
    probe.on('close', (code) => resolve(code === 0 && output.trim().startsWith('audio')));
  });
}

async function requireServerMember(userId) {
  for (const serverId of SERVER_IDS) {
    try {
      await requireMember(serverId, userId);
      return;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  throw new HttpError(403, 'Вы не участник сервера с саундбордом');
}

async function uploadSound(req, token) {
  const user = await requireUser(token);
  await requireServerMember(user._id);

  // Members may add sounds, but the shared folder must not fill the disk.
  // The list is cached, so this costs one readdir at most.
  const existing = await loadSounds();
  if (existing.list.length >= MAX_SOUNDS) {
    throw new HttpError(507, `Достигнут лимит: ${MAX_SOUNDS} звуков`);
  }
  const usedBytes = existing.list.reduce((sum, sound) => sum + sound.size, 0);
  if (usedBytes >= MAX_SOUNDS_MB * 1024 * 1024) {
    throw new HttpError(507, `Каталог звуков заполнен (${MAX_SOUNDS_MB} МБ)`);
  }

  const header = req.headers['x-filename'];
  if (typeof header !== 'string' || !header) throw new HttpError(400, 'Не указано имя файла');

  let original = header;
  try {
    original = decodeURIComponent(header);
  } catch {
    // use the header as is
  }

  const ext = path.extname(original).toLowerCase();
  if (!AUDIO_EXT.has(ext)) {
    throw new HttpError(400, `Формат не поддерживается. Можно: ${[...AUDIO_EXT].join(', ')}`);
  }

  const base = slugifyFilename(path.basename(original, path.extname(original))) || 'sound';
  const dir = path.join(SOUNDS_DIR, 'custom');
  await fsp.mkdir(dir, { recursive: true });

  let target = '';
  let id = '';
  for (let n = 1; n <= 999; n += 1) {
    const filename = n === 1 ? `${base}${ext}` : `${base}-${n}${ext}`;
    target = path.join(dir, filename);
    if (!fs.existsSync(target)) {
      id = `custom/${filename.slice(0, -ext.length)}`;
      break;
    }
  }
  if (!id) throw new HttpError(409, 'Слишком много файлов с таким именем');

  const tmp = `${target}.${process.pid}.${Date.now()}.part`;
  let handle = null;
  let size = 0;
  try {
    handle = await fsp.open(tmp, 'w');
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        throw new HttpError(413, `Файл больше ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} МБ`);
      }
      await handle.write(chunk);
    }
    await handle.close();
    handle = null;

    if (size === 0) throw new HttpError(400, 'Пустой файл');
    if (usedBytes + size > MAX_SOUNDS_MB * 1024 * 1024) {
      throw new HttpError(507, `Каталог звуков заполнен (${MAX_SOUNDS_MB} МБ)`);
    }
    if (!(await probeAudio(tmp))) throw new HttpError(400, 'В файле не найден звук');

    await fsp.rename(tmp, target);
  } catch (error) {
    try { await handle?.close(); } catch {}
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }

  await refreshSounds({ force: true });
  log(`uploaded ${id} by ${user.username} (${size} bytes)`);

  const { byId } = await loadSounds(true);
  const sound = byId.get(id);
  const { volume: master } = await readSettings();
  return {
    ok: true,
    sound: sound ? await soundPayload(sound, master) : { id },
    sounds: (await soundsPayload()).sounds,
  };
}

// ------------------------------------------------------- Edit and delete
//
// Any member of the server may rename a sound or pick another emoji, and may
// delete any sound. Built-in files live on the host bind mount
// (./soundboard/sounds/builtin), so deleting one persists across rebuilds; it
// can be restored by putting the file back into that folder.

async function writeMeta(meta) {
  const file = path.join(SOUNDS_DIR, 'meta.json');
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`);
  await fsp.rename(tmp, file);
}

async function updateSoundMeta(req, token) {
  const body = await readJson(req);
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id) throw new HttpError(400, 'Не указан звук');

  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
  const emoji = typeof body.emoji === 'string' ? body.emoji.trim().slice(0, 16) : '';
  if (!name && !emoji) throw new HttpError(400, 'Укажите название или эмодзи');

  let volume = null;
  if (body.volume !== undefined && body.volume !== null && body.volume !== '') {
    const value = Number(body.volume);
    if (!Number.isFinite(value)) throw new HttpError(400, 'Некорректная громкость');
    volume = clampVolume(value);
  }

  const user = await requireUser(token);
  await requireServerMember(user._id);

  const { byId } = await loadSounds(true);
  const sound = byId.get(id);
  if (!sound) throw new HttpError(404, 'Звук не найден');

  const meta = await readMeta();
  const current = meta[id] && typeof meta[id] === 'object' ? meta[id] : {};
  meta[id] = {
    ...current,
    name: name || sound.name,
    emoji: emoji || sound.emoji,
    volume: volume === null ? sound.volume : volume,
  };
  await writeMeta(meta);
  await refreshSounds({ force: true });
  log(`edited ${id} by ${user.username}${volume === null ? '' : ` (volume ${volume}%)`}`);

  const { byId: fresh } = await loadSounds(true);
  const updated = fresh.get(id);
  const { volume: master } = await readSettings();
  return {
    ok: true,
    sound: updated ? await soundPayload(updated, master) : { id },
    sounds: (await soundsPayload()).sounds,
  };
}

async function deleteSound(req, token) {
  const body = await readJson(req);
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id) throw new HttpError(400, 'Не указан звук');

  const user = await requireUser(token);
  await requireServerMember(user._id);

  const { byId } = await loadSounds(true);
  const sound = byId.get(id);
  if (!sound) throw new HttpError(404, 'Звук не найден');

  const file = path.resolve(sound.file);
  const root = path.resolve(SOUNDS_DIR);
  if (!file.startsWith(`${root}${path.sep}`)) throw new HttpError(403, 'Недопустимый путь');

  await fsp.rm(file, { force: true });
  const { volume: master } = await readSettings();
  await fsp.rm(path.join(CACHE_DIR, `${cacheKey(sound, master)}.pcm`), { force: true }).catch(() => {});

  const meta = await readMeta();
  if (meta[id]) {
    delete meta[id];
    await writeMeta(meta);
  }
  await refreshSounds({ force: true });
  log(`deleted ${id} by ${user.username}`);

  return { ok: true, sounds: (await soundsPayload()).sounds };
}

// ------------------------------------------------------------- Shared volume
//
// One slider for every sound. Changing it re-converts the sounds lazily (the
// new value is part of the conversion cache key) and tells every open page and
// client panel about the new level over SSE.

async function updateSettings(req, token) {
  const body = await readJson(req);
  if (body.volume === undefined || body.volume === null || body.volume === '') {
    throw new HttpError(400, 'Не указана громкость');
  }
  const value = Number(body.volume);
  if (!Number.isFinite(value)) throw new HttpError(400, 'Некорректная громкость');
  const volume = clampVolume(value);

  const user = await requireUser(token);
  await requireServerMember(user._id);

  const current = await readSettings();
  await writeSettings({ volume });
  if (current.volume !== volume) await clearConversionCache();

  await refreshSounds({ force: true });
  log(`master volume set to ${volume}% by ${user.username}`);

  return {
    ok: true,
    masterVolume: volume,
    sounds: (await soundsPayload()).sounds,
  };
}

// ---------------------------------------------------------------- Voice

const sessions = new Map();

class ChannelSession {
  constructor(channelId) {
    this.channelId = channelId;
    this.room = null;
    this.source = null;
    this.track = null;
    this.queue = [];
    this.playing = false;
    this.connecting = null;
    this.idleTimer = null;
    this.closed = false;
  }

  get connected() {
    return Boolean(this.room?.isConnected);
  }

  async ensureConnected() {
    if (this.connected) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      // No join_call here on purpose: it would register a voice state and the
      // bot would show up in the channel for everyone. A self-signed token is
      // enough for LiveKit to let us publish.
      const token = liveKitToken({
        room: this.channelId,
        identity: BOT_USER_ID || 'soundboard',
        name: 'Soundboard',
      });

      const room = new Room();
      await room.connect(LIVEKIT_URL, token, { autoSubscribe: false, dynacast: false });

      const source = new AudioSource(48000, 1, 1000);
      const track = LocalAudioTrack.createAudioTrack('soundboard', source);
      await room.localParticipant.publishTrack(track, {
        name: 'soundboard',
        source: TrackSource.SOURCE_MICROPHONE,
      });

      room.on(RoomEvent.Disconnected, () => {
        log(`livekit disconnected from ${this.channelId}`);
        this.reset();
      });

      this.room = room;
      this.source = source;
      this.track = track;
      log(`publishing to ${this.channelId} (room ${room.name || '?'}) without joining the call`);
    })();

    try {
      await this.connecting;
    } catch (error) {
      this.connecting = null;
      sessions.delete(this.channelId);
      try { await this.teardown(); } catch {}
      throw error;
    } finally {
      this.connecting = null;
    }
  }

  enqueue(pcm, meta = {}) {
    this.queue.push({ pcm, meta });
    this.touch();
    void this.pump();
  }

  async pump() {
    if (this.playing) return;
    this.playing = true;
    try {
      while (this.queue.length && !this.closed) {
        const { pcm, meta } = this.queue.shift();
        await this.playPcm(pcm, meta);
      }
    } catch (error) {
      log(`playback error in ${this.channelId}: ${error.message}`);
      this.queue.length = 0;
      await this.teardown();
    } finally {
      this.playing = false;
      this.touch();
    }
  }

  async playPcm(pcm, meta = {}) {
    if (!this.source) throw new Error('audio source is not ready');
    const durationMs = Math.round((pcm.length / 48000) * 1000);
    // Tell every open client who started this sound, so the UI can show the
    // requester as speaking for exactly as long as it plays.
    broadcastSse('play', {
      channelId: this.channelId,
      soundId: meta.soundId || '',
      name: meta.name || '',
      emoji: meta.emoji || '',
      userId: meta.userId || '',
      username: meta.username || '',
      displayName: meta.displayName || meta.username || '',
      avatar: meta.avatar || '',
      durationMs,
      at: Date.now(),
    });
    let nextAt = performance.now() - LEAD_MS;
    for (let offset = 0; offset < pcm.length; offset += FRAME_SAMPLES) {
      if (this.closed) return;
      const chunk = pcm.subarray(offset, Math.min(offset + FRAME_SAMPLES, pcm.length));
      // @livekit/rtc-node builds the native frame from data.buffer and ignores
      // the view's byteOffset/byteLength. Passing a subarray therefore made the
      // source replay the first 20 ms of the file for the whole sound. Copy
      // every frame into its own buffer so the native side sees the right audio.
      const frameData = new Int16Array(FRAME_SAMPLES);
      frameData.set(chunk);
      await this.source.captureFrame(
        new AudioFrame(frameData, 48000, 1, FRAME_SAMPLES),
      );
      nextAt += FRAME_MS;
      const delay = nextAt - performance.now();
      if (delay > 0) await sleep(delay);
    }
  }

  touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.queue.length === 0 && !this.playing) {
        log(`idle, stopping publishing in ${this.channelId}`);
        void this.teardown();
      }
    }, IDLE_MS);
  }

  reset() {
    this.room = null;
    this.source = null;
    this.track = null;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    sessions.delete(this.channelId);
  }

  async teardown() {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    try { await this.room?.disconnect(); } catch {}
    try { await this.track?.close(); } catch {}
    this.room = null;
    this.source = null;
    this.track = null;
    sessions.delete(this.channelId);
    log(`stopped publishing in ${this.channelId}`);
  }
}

function sessionFor(channelId, create = true) {
  let session = sessions.get(channelId);
  if (!session && create) {
    session = new ChannelSession(channelId);
    sessions.set(channelId, session);
  }
  return session;
}

// ---------------------------------------------------------------- Limits
//
// In-memory counters: there is exactly one process, and losing them on
// restart is the right trade-off. The client address comes from Caddy, which
// sets X-Forwarded-For itself; take the last hop, the part we appended.
const rateBuckets = new Map();

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    const parts = forwarded.split(',');
    const last = parts[parts.length - 1].trim();
    if (net.isIP(last)) return last;
  }
  return req.socket.remoteAddress || 'unknown';
}

function rateLimit(req, bucket, limit, windowMs) {
  const key = `${bucket}|${clientIp(req)}`;
  const now = Date.now();
  let entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, entry);
  }
  entry.count += 1;

  // A scan from many addresses must not grow the map without bound.
  if (rateBuckets.size > 2000) {
    for (const [otherKey, other] of rateBuckets) {
      if (other.resetAt <= now) rateBuckets.delete(otherKey);
    }
  }

  if (entry.count > limit) {
    const retry = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    const error = new HttpError(429, `Слишком много запросов, подождите ${retry} с`);
    error.retryAfter = retry;
    throw error;
  }
}

// ---------------------------------------------------------------- HTTP

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024) throw new HttpError(413, 'Слишком большой запрос');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Некорректный JSON');
  }
}

function sessionToken(req, body) {
  const header = req.headers['x-session-token'];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7);
  if (body && typeof body.token === 'string' && body.token) return body.token;
  return '';
}

async function requireUser(token) {
  if (!token) throw new HttpError(401, 'Нужно войти в Stoat');
  return apiFetch('/users/@me', { token });
}

// /api/status is polled every 4 s, and opening the page asks twice more, so
// validating the same token against the API each time is wasteful. Cache the
// answer briefly; mutations still use the uncached requireUser.
const sessionCache = new Map();
const SESSION_TTL_MS = 60 * 1000;

async function requireUserCached(token) {
  if (!token) throw new HttpError(401, 'Нужно войти в Stoat');
  const key = crypto.createHash('sha256').update(token).digest('base64url');
  const hit = sessionCache.get(key);
  if (hit && Date.now() - hit.at < SESSION_TTL_MS) return hit.user;

  const user = await requireUser(token);
  sessionCache.set(key, { at: Date.now(), user });
  if (sessionCache.size > 200) {
    const now = Date.now();
    for (const [otherKey, other] of sessionCache) {
      if (now - other.at >= SESSION_TTL_MS) sessionCache.delete(otherKey);
    }
  }
  return user;
}

// EventSource cannot send headers, and a session token in a URL ends up in
// history and proxy logs. The page asks for a short-lived signed ticket
// instead; the stream URL then carries something useless two minutes later.
const streamTicketSecret = crypto.randomBytes(32);
const STREAM_TICKET_MS = 2 * 60 * 1000;

function makeStreamTicket() {
  const exp = Date.now() + STREAM_TICKET_MS;
  const nonce = crypto.randomBytes(9).toString('base64url');
  const sig = crypto.createHmac('sha256', streamTicketSecret)
    .update(`${exp}.${nonce}`)
    .digest('base64url');
  return `${exp}.${nonce}.${sig}`;
}

function readStreamTicket(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [exp, nonce, sig] = parts;
  const expected = crypto.createHmac('sha256', streamTicketSecret)
    .update(`${exp}.${nonce}`)
    .digest('base64url');
  const given = Buffer.from(sig);
  const want = Buffer.from(expected);
  if (given.length !== want.length) return false;
  if (!crypto.timingSafeEqual(given, want)) return false;
  return Number(exp) > Date.now();
}

// Membership lookups are the most rate-limited calls, and they change rarely.
// Cache positives for a few minutes and negatives briefly.
const MEMBER_TTL_MS = 5 * 60 * 1000;
const MEMBER_NEGATIVE_TTL_MS = 60 * 1000;
const memberCache = new Map();

async function requireMember(serverId, userId) {
  const key = `${serverId}|${userId}`;
  const cached = memberCache.get(key);
  if (cached) {
    const ttl = cached.ok ? MEMBER_TTL_MS : MEMBER_NEGATIVE_TTL_MS;
    if (Date.now() - cached.at < ttl) {
      if (cached.ok) return;
      throw cached.error;
    }
    memberCache.delete(key);
  }

  try {
    await apiFetch(`/servers/${serverId}/members/${userId}`, { bot: true });
  } catch (error) {
    if (error.status === 404) {
      memberCache.set(key, { at: Date.now(), ok: false, error });
    } else {
      log(`member check failed for ${userId} in ${serverId}: ${error.apiType || error.status || error.message}`);
    }
    throw error;
  }

  memberCache.set(key, { at: Date.now(), ok: true });
}

// Stoat v0.16 has no REST route that lists the servers of a user (the client
// gets them from the Ready event), so the soundboard is pointed at the
// server(s) configured in SERVER_ID / SERVER_IDS.
async function listChannels(token) {
  const me = await requireUser(token);
  const channels = [];

  for (const serverId of SERVER_IDS) {
    let server;
    try {
      server = await apiFetch(`/servers/${serverId}`, { bot: true });
    } catch {
      continue;
    }

    try {
      await requireMember(serverId, BOT_USER_ID);
      await requireMember(serverId, me._id);
    } catch {
      continue; // the bot or the user is not in this server
    }

    for (const channelId of server.channels || []) {
      try {
        const channel = await apiFetch(`/channels/${channelId}`, { token });
        if (channel && channel.voice && channel.server) {
          channels.push({
            id: channel._id,
            name: channel.name,
            serverId: server._id,
            serverName: server.name,
            joined: false,
          });
        }
      } catch {
        // channel may have vanished between requests
      }
    }
  }

  const voiceChannelId = await currentVoiceChannel(me._id);
  for (const channel of channels) channel.joined = channel.id === voiceChannelId;

  return { me: { id: me._id, username: me.username }, channels, voiceChannelId };
}

async function playSound(req, token) {
  const body = await readJson(req);
  const channelId = typeof body.channelId === 'string' ? body.channelId : '';
  const soundId = typeof body.soundId === 'string' ? body.soundId : '';
  if (!channelId || !soundId) throw new HttpError(400, 'Нужны channelId и soundId');

  const user = await requireUser(token);

  const channel = await apiFetch(`/channels/${channelId}`, { bot: true });
  if (!channel?.voice || !channel.server) {
    throw new HttpError(400, 'Это не голосовой канал');
  }

  try {
    await requireMember(channel.server, user._id);
  } catch (error) {
    if (error.status === 404) throw new HttpError(403, 'Вы не участник этого сервера');
    throw new HttpError(503, 'Stoat API временно недоступен, попробуйте ещё раз');
  }

  // Sounds may only be played into the channel the user is currently sitting
  // in. Redis is the source of truth the API itself uses (vc_members:<id>).
  await requireVoiceChannel(channelId, user._id);

  const { byId } = await loadSounds();
  const sound = byId.get(soundId);
  if (!sound) throw new HttpError(404, 'Такого звука нет');

  const last = lastPlayed.get(user._id) || 0;
  const now = Date.now();
  if (now - last < MIN_INTERVAL_MS) {
    const wait = Math.ceil((MIN_INTERVAL_MS - (now - last)) / 1000);
    throw new HttpError(429, `Слишком часто, подождите ${wait} с`);
  }

  const session = sessionFor(channelId);
  if (session.queue.length >= MAX_QUEUED) {
    throw new HttpError(429, 'Очередь звуков переполнена');
  }
  lastPlayed.set(user._id, now);

  await session.ensureConnected();
  const pcm = await readPcm(sound);
  const avatarId = user.avatar && (user.avatar._id || user.avatar.id);
  session.enqueue(pcm, {
    soundId: sound.id,
    name: sound.name,
    emoji: sound.emoji,
    userId: user._id,
    username: user.username,
    displayName: user.display_name || user.username,
    // The client rings the avatar of whoever started the sound. A default
    // avatar URL contains the user id, a custom one does not, so send the
    // exact URL the client will see in the DOM.
    avatar: avatarId
      ? `/autumn/avatars/${avatarId}`
      : `/api/users/${user._id}/default_avatar`,
  });
  log(`play "${sound.id}" by ${user.username} in ${channelId}`);

  return {
    ok: true,
    sound: { id: sound.id, name: sound.name, emoji: sound.emoji },
    queued: session.queue.length,
  };
}

const lastPlayed = new Map();

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === BASE) {
    res.writeHead(302, { Location: `${BASE}/` });
    res.end();
    return;
  }
  if (!pathname.startsWith(`${BASE}/`)) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  const route = pathname.slice(BASE.length) || '/';

  if (route === '/api/events/ticket' && req.method === 'GET') {
    rateLimit(req, 'ticket', 30, 60 * 1000);
    await requireUserCached(sessionToken(req, null));
    sendJson(res, 200, { ticket: makeStreamTicket(), ttlMs: STREAM_TICKET_MS });
    return;
  }

  if (route === '/api/events' && req.method === 'GET') {
    if (!readStreamTicket(url.searchParams.get('ticket'))) {
      throw new HttpError(401, 'Нужен тикет для потока событий');
    }
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      throw new HttpError(503, 'Поток событий перегружен');
    }
    const ip = clientIp(req);
    const fromIp = sseByIp.get(ip) || 0;
    if (fromIp >= MAX_SSE_PER_IP) {
      throw new HttpError(429, 'Слишком много подключений к потоку событий');
    }
    sseByIp.set(ip, fromIp + 1);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
      const left = (sseByIp.get(ip) || 1) - 1;
      if (left <= 0) sseByIp.delete(ip);
      else sseByIp.set(ip, left);
    });

    soundsPayload()
      .then(({ sounds }) => res.write(`event: sounds\ndata: ${JSON.stringify({ sounds })}\n\n`))
      .catch((error) => log(`sse initial sounds failed: ${error.message}`));
    return;
  }

  if (route === '/api/config' && req.method === 'GET') {
    const { sounds, masterVolume } = await soundsPayload();
    sendJson(res, 200, {
      botUserId: BOT_USER_ID,
      defaultChannelId: process.env.VOICE_CHANNEL_ID || '',
      sounds,
      masterVolume,
      maxSeconds: MAX_SECONDS,
      minIntervalMs: MIN_INTERVAL_MS,
      maxUploadMb: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024),
    });
    return;
  }

  if (route === '/api/channels' && req.method === 'GET') {
    const token = sessionToken(req, null);
    sendJson(res, 200, await listChannels(token));
    return;
  }

  if (route === '/api/voice' && req.method === 'GET') {
    rateLimit(req, 'voice', 120, 60 * 1000);
    const token = sessionToken(req, null);
    const me = await requireUserCached(token);
    sendJson(res, 200, { channelId: await currentVoiceChannel(me._id) });
    return;
  }

  if (route === '/api/preview' && req.method === 'GET') {
    rateLimit(req, 'preview', 30, 60 * 1000);
    await requireUserCached(sessionToken(req, null));
    const id = url.searchParams.get('id') || '';
    const { byId } = await loadSounds();
    const base = byId.get(id);
    if (!base) throw new HttpError(404, 'Звук не найден');

    // The editor previews the pending volume before saving it, so the value
    // comes from the query string; the converted PCM is cached per volume.
    const requested = url.searchParams.get('volume');
    const sound = requested === null ? base : { ...base, volume: clampVolume(requested) };

    const pcm = await toPcm(sound);
    const stat = await fsp.stat(pcm);
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Length': 44 + stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write(wavHeader(stat.size));
    const stream = fs.createReadStream(pcm);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return;
  }

  if (route === '/api/play' && req.method === 'POST') {
    rateLimit(req, 'play', 30, 60 * 1000);
    const token = sessionToken(req, null);
    sendJson(res, 202, await playSound(req, token));
    return;
  }

  if (route === '/api/sounds' && req.method === 'POST') {
    rateLimit(req, 'upload', 40, 60 * 60 * 1000);
    const token = sessionToken(req, null);
    sendJson(res, 201, await uploadSound(req, token));
    return;
  }

  if (route === '/api/sounds/update' && req.method === 'POST') {
    rateLimit(req, 'edit', 60, 60 * 1000);
    const token = sessionToken(req, null);
    sendJson(res, 200, await updateSoundMeta(req, token));
    return;
  }

  if (route === '/api/sounds/delete' && req.method === 'POST') {
    rateLimit(req, 'edit', 60, 60 * 1000);
    const token = sessionToken(req, null);
    sendJson(res, 200, await deleteSound(req, token));
    return;
  }

  if (route === '/api/settings' && req.method === 'POST') {
    rateLimit(req, 'settings', 30, 60 * 1000);
    const token = sessionToken(req, null);
    sendJson(res, 200, await updateSettings(req, token));
    return;
  }

  if (route === '/api/status' && req.method === 'GET') {
    rateLimit(req, 'status', 120, 60 * 1000);
    await requireUserCached(sessionToken(req, null));
    sendJson(res, 200, {
      channels: [...sessions.values()]
        .filter((session) => session.connected || session.connecting)
        .map((session) => ({
          id: session.channelId,
          connected: session.connected,
          playing: session.playing,
          queued: session.queue.length,
        })),
    });
    return;
  }

  if (route === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, sessions: sessions.size });
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    const file = route === '/' ? 'index.html' : route.slice(1);
    if (!/^[\w.\-/]+$/.test(file) || file.includes('..')) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const full = path.join(__dirname, 'public', file);
    try {
      const stat = await fsp.stat(full);
      if (!stat.isFile()) throw new Error('not a file');
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'Content-Length': stat.size,
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(full).pipe(res);
      }
      return;
    } catch {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) log(`error ${req.method} ${req.url}: ${error.message}`);
    if (!res.headersSent) {
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      sendJson(res, status, { error: error.message || 'Внутренняя ошибка' });
    } else {
      res.end();
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  log(`soundboard listening on :${PORT} (base ${BASE}, api ${API_URL}, livekit ${LIVEKIT_URL})`);
  loadSounds(true)
    .then(({ list }) => {
      soundsSignature = soundsSignatureOf(list);
      log(`found ${list.length} sounds in ${SOUNDS_DIR}`);
    })
    .catch((error) => log(`sound scan failed: ${error.message}`));

  redisCommand('PING')
    .then(() => log(`redis ok at ${redisTarget.host}:${redisTarget.port}`))
    .catch((error) => log(`redis unavailable: ${error.message}`));

  readSettings()
    .then(({ volume }) => {
      masterVolume = volume;
      log(`master volume is ${volume}%`);
    })
    .catch((error) => log(`settings read failed: ${error.message}`));

  try {
    fs.watch(SOUNDS_DIR, { recursive: true }, scheduleSoundsRefresh)
      .on('error', (error) => log(`sound watch failed: ${error.message}`));
  } catch (error) {
    log(`sound watch unavailable: ${error.message}`);
  }

  // Backstop for filesystems where inotify does not report changes.
  setInterval(() => {
    refreshSounds().catch((error) => log(`sound poll failed: ${error.message}`));
  }, 30000);
});

async function shutdown(signal) {
  log(`${signal}, shutting down`);
  server.close();
  await Promise.all([...sessions.values()].map((session) => session.teardown()));
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
