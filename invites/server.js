// Invite management for the self-hosted Stoat instance.
//
// The upstream API (v0.16.5) only knows `account_invites` with `used` and
// `claimed_by`: it never checks `used`, has no expiry and no use counter. This
// service owns those extra rules:
//
//   GET  /invites/api/health            liveness, no auth
//   GET  /invites/api/me                privileged user info
//   GET  /invites/api/invites           list codes and their state
//   POST /invites/api/invites           create {count, maxUses, expiresInHours, note}
//   POST /invites/api/invites/revoke    delete {code}
//
// and it sits in front of registration:
//
//   POST /api/auth/account/create       validate + consume the code atomically,
//                                       then forward the request to the API
//
// The client panel lives in web/invites-patch.js and talks to this service from
// the same origin with the session token it already keeps in localStorage.
//
// Codes are 12 characters from an unambiguous alphabet, in the same
// `xxxx-xxxx-xxxx` shape as scripts/invites/make-invites.sh. Extra fields
// (`created_at`, `expires_at`, `max_uses`, `uses`, `note`, `created_by`) are
// ignored by the API, which only `$set`s `used` and `claimed_by` on success.

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const __filename = fileURLToPath(import.meta.url);

export const BASE = '/invites';
export const REGISTRATION_PATH = '/api/auth/account/create';

const PORT = Number(process.env.PORT || 8100);
const API_URL = (process.env.API_URL || 'http://api:14702').replace(/\/+$/, '');
const MONGO_URL = process.env.MONGO_URL || 'mongodb://database:27017';
const MONGO_DB = process.env.MONGO_DB || 'revolt';
const SESSION_TTL_MS = 60 * 1000;
const ADMIN_WINDOW_MS = 60 * 1000;
const ADMIN_LIMIT = 120;
const REGISTER_WINDOW_MS = 60 * 1000;
const REGISTER_LIMIT = 30;
const MAX_ADMIN_BODY = 16 * 1024;
const MAX_REGISTER_BODY = 64 * 1024;
const MAX_LIST = 1000;
const MAX_COUNT = 20;
const MAX_USES = 100;
const MAX_NOTE = 200;
const MAX_EXPIRY_HOURS = 24 * 365 * 5;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

const CODE_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{4}-[abcdefghjkmnpqrstuvwxyz23456789]{4}-[abcdefghjkmnpqrstuvwxyz23456789]{4}$/;

function log(message) {
  console.log(`${new Date().toISOString()} invites: ${message}`);
}

export class HttpError extends Error {
  constructor(status, message, type = '') {
    super(message);
    this.status = status;
    this.type = type;
  }
}

// ------------------------------------------------------------------ helpers

export function generateCode(bytes = crypto.randomBytes(12)) {
  let raw = '';
  for (const byte of bytes) raw += ALPHABET[byte % ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function boundedInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

export function normalizeCreateInput(input = {}, now = Date.now()) {
  const body = input && typeof input === 'object' ? input : {};
  const count = boundedInt(body.count, 1, 1, MAX_COUNT);
  const maxUses = boundedInt(body.maxUses, 1, 1, MAX_USES);

  let expiresAt = null;
  if (body.expiresInHours !== undefined && body.expiresInHours !== null && body.expiresInHours !== '') {
    const hours = Number(body.expiresInHours);
    if (!Number.isFinite(hours) || hours <= 0) {
      throw new HttpError(400, 'Срок жизни должен быть положительным числом часов');
    }
    if (hours > MAX_EXPIRY_HOURS) {
      throw new HttpError(400, 'Срок жизни слишком большой');
    }
    expiresAt = new Date(now + hours * 60 * 60 * 1000);
  }

  const note = String(body.note ?? '').trim().slice(0, MAX_NOTE);
  return { count, maxUses, expiresAt, note };
}

function asDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function inviteStatus(doc, now = Date.now()) {
  const maxUses = Number.isInteger(doc?.max_uses) ? doc.max_uses : 1;
  const uses = Number.isInteger(doc?.uses) ? doc.uses : doc?.used ? 1 : 0;
  const expiresAt = asDate(doc?.expires_at);

  if (expiresAt && expiresAt.getTime() <= now) return 'expired';
  if (uses >= maxUses) return 'used';
  if (uses > 0) return 'partial';
  return 'free';
}

export function serializeInvite(doc, users = new Map(), now = Date.now()) {
  const claimant = doc.claimed_by ? users.get(doc.claimed_by) : null;
  const createdAt = asDate(doc.created_at);
  const expiresAt = asDate(doc.expires_at);

  return {
    code: String(doc._id),
    status: inviteStatus(doc, now),
    used: !!doc.used,
    uses: Number.isInteger(doc.uses) ? doc.uses : doc.used ? 1 : 0,
    maxUses: Number.isInteger(doc.max_uses) ? doc.max_uses : 1,
    createdAt: createdAt ? createdAt.toISOString() : null,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    note: typeof doc.note === 'string' ? doc.note : '',
    createdBy: doc.created_by || null,
    claimedBy: doc.claimed_by || null,
    claimedByName: claimant
      ? claimant.display_name || claimant.username || String(doc.claimed_by)
      : doc.claimed_by || null,
  };
}

function tokenFrom(req) {
  const header = req.headers['x-session-token'];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7);
  return '';
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    // Caddy appends the real peer to any client-supplied value, so the last
    // entry is the one we can trust for rate limits and forwarded headers.
    const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

// ------------------------------------------------------------------ responses

function sendJson(res, status, payload, extra = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

function sendError(res, error) {
  if (error instanceof HttpError) {
    if (error.type) sendJson(res, error.status, { type: error.type });
    else sendJson(res, error.status, { error: error.message });
    return;
  }
  // Do not log stacks: a database error can include the invite code in its
  // filter or duplicate-key message, and codes are secrets.
  log(`unhandled: ${(error && error.message) || error}`);
  sendJson(res, 500, { error: 'Внутренняя ошибка' });
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Слишком большой запрос');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit = MAX_ADMIN_BODY) {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new HttpError(400, 'Некорректный JSON');
  }
}

// Per-process sliding windows. The instance has a handful of users, so a map is
// enough; expired keys are dropped whenever the map grows.
const windows = new Map();

function allow(key, limit, windowMs) {
  const now = Date.now();
  const current = windows.get(key);
  if (!current || now - current.start >= windowMs) {
    windows.set(key, { start: now, count: 1 });
    if (windows.size > 5000) {
      for (const [otherKey, bucket] of windows) {
        if (now - bucket.start >= ADMIN_WINDOW_MS) windows.delete(otherKey);
      }
    }
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

// ------------------------------------------------------------------ sessions

const sessionCache = new Map();

async function requireUser(token, apiUrl = API_URL) {
  if (!token) throw new HttpError(401, 'Нужно войти в Stoat');

  const key = crypto.createHash('sha256').update(token).digest('base64url');
  const cached = sessionCache.get(key);
  if (cached && Date.now() - cached.at < SESSION_TTL_MS) return cached.user;

  let response;
  try {
    response = await fetch(`${apiUrl}/users/@me`, {
      headers: { 'X-Session-Token': token },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    log(`session check failed: ${error.message}`);
    throw new HttpError(502, 'API Stoat недоступен');
  }

  if (response.status === 401) throw new HttpError(401, 'Сессия истекла');
  if (!response.ok) throw new HttpError(502, 'API Stoat вернул ошибку');

  const user = await response.json().catch(() => null);
  if (!user) throw new HttpError(502, 'API Stoat вернул пустой ответ');

  sessionCache.set(key, { at: Date.now(), user });
  if (sessionCache.size > 500) {
    const now = Date.now();
    for (const [otherKey, entry] of sessionCache) {
      if (now - entry.at >= SESSION_TTL_MS) sessionCache.delete(otherKey);
    }
  }
  return user;
}

async function requirePrivileged(token, apiUrl = API_URL) {
  const user = await requireUser(token, apiUrl);
  if (user.privileged !== true) throw new HttpError(403, 'Только владелец инстанса');
  return user;
}

// ------------------------------------------------------------------ store

export class InviteStore {
  constructor(db) {
    this.col = db.collection('account_invites');
    this.users = db.collection('users');
  }

  // Older codes have only `used`/`claimed_by`. Give them the counters and
  // defaults the panel and the registration gate expect. `used=true` means the
  // one allowed use already happened, so those become exhausted immediately.
  async init() {
    await this.col.createIndex({ expires_at: 1 });
    await this.col.updateMany({ max_uses: { $exists: false } }, { $set: { max_uses: 1 } });
    await this.col.updateMany(
      { uses: { $exists: false }, used: true },
      { $set: { uses: 1 } },
    );
    await this.col.updateMany({ uses: { $exists: false } }, { $set: { uses: 0 } });
  }

  async list(now = Date.now()) {
    const docs = await this.col
      .find({})
      .sort({ created_at: -1, _id: 1 })
      .limit(MAX_LIST)
      .toArray();

    const ids = [...new Set(docs.map((doc) => doc.claimed_by).filter(Boolean))];
    const users = new Map();
    if (ids.length) {
      const found = await this.users
        .find({ _id: { $in: ids } })
        .project({ username: 1, display_name: 1 })
        .toArray();
      for (const user of found) users.set(user._id, user);
    }

    return docs.map((doc) => serializeInvite(doc, users, now));
  }

  async create({ count, maxUses, expiresAt, note }, user) {
    const created = [];
    const createdAt = new Date();

    for (let index = 0; index < count; index += 1) {
      let inserted = false;
      for (let attempt = 0; attempt < 20 && !inserted; attempt += 1) {
        const code = generateCode();
        const doc = {
          _id: code,
          used: false,
          claimed_by: null,
          created_at: createdAt,
          created_by: user.id,
          expires_at: expiresAt,
          max_uses: maxUses,
          uses: 0,
          note,
        };
        try {
          await this.col.insertOne(doc);
          created.push(serializeInvite(doc, new Map(), createdAt.getTime()));
          inserted = true;
        } catch (error) {
          if (error?.code !== 11000) throw error;
        }
      }
      if (!inserted) throw new HttpError(500, 'Не удалось создать код');
    }

    return created;
  }

  async revoke(code) {
    const result = await this.col.deleteOne({ _id: code });
    return result.deletedCount;
  }

  // Atomically takes one use. A code with no metadata is treated as a legacy
  // single-use code. The API itself ignores `used`, so this check is what
  // actually makes a code one-time (or N-time).
  async consume(code, now = new Date()) {
    const filter = {
      _id: code,
      $and: [
        {
          $or: [
            { expires_at: { $exists: false } },
            { expires_at: null },
            { expires_at: { $gt: now } },
          ],
        },
        {
          $expr: {
            $lt: [{ $ifNull: ['$uses', 0] }, { $ifNull: ['$max_uses', 1] }],
          },
        },
      ],
    };

    const claimed = await this.col.findOneAndUpdate(
      filter,
      { $inc: { uses: 1 } },
      { returnDocument: 'before' },
    );
    if (claimed) return { ok: true, reason: 'ok' };

    const existing = await this.col.findOne(
      { _id: code },
      { projection: { used: 1, uses: 1, max_uses: 1, expires_at: 1 } },
    );
    if (!existing) return { ok: false, reason: 'missing' };
    return {
      ok: false,
      reason: inviteStatus(existing, now.getTime()) === 'expired' ? 'expired' : 'exhausted',
    };
  }

  async rollback(code) {
    await this.col.updateOne({ _id: code, uses: { $gt: 0 } }, { $inc: { uses: -1 } });
  }
}

// ------------------------------------------------------------------ registration gate

async function forwardRegistration(req, res, store, apiUrl = API_URL) {
  const raw = await readBody(req, MAX_REGISTER_BODY);
  let body = null;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    // Let the API return its own IncorrectData error.
  }

  const invite = body && typeof body.invite === 'string' ? body.invite.trim() : '';
  if (invite) {
    const claim = await store.consume(invite);
    if (!claim.ok) {
      sendJson(res, 400, { type: 'InvalidInvite' });
      return;
    }
  }

  // The API is case-sensitive and does not trim, so forward the code exactly
  // as it was consumed instead of the raw paste.
  const outgoing =
    body && invite && invite !== body.invite
      ? Buffer.from(JSON.stringify({ ...body, invite }))
      : raw;

  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (
      value === undefined ||
      ['host', 'content-length', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade'].includes(name)
    ) {
      continue;
    }
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  if (!headers['content-type']) headers['content-type'] = 'application/json';
  // Do not pass a client-supplied chain on to the API: give it the peer Caddy
  // actually saw, so its own rate limits key on the real address.
  headers['x-forwarded-for'] = clientIp(req);
  headers['x-real-ip'] = clientIp(req);

  let upstream;
  try {
    upstream = await fetch(`${apiUrl}/auth/account/create`, {
      method: 'POST',
      headers,
      body: outgoing,
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    log(`registration forward failed: ${error.message}`);
    if (invite) await store.rollback(invite).catch(() => {});
    sendJson(res, 502, { type: 'InternalError' });
    return;
  }

  const payload = Buffer.from(await upstream.arrayBuffer());
  if (invite && upstream.status >= 400) {
    await store.rollback(invite).catch((error) => log(`rollback failed: ${error.message}`));
  }

  const outHeaders = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  for (const [name, value] of upstream.headers) {
    const key = name.toLowerCase();
    if (['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'set-cookie'].includes(key)) {
      continue;
    }
    outHeaders[key] = value;
  }

  res.writeHead(upstream.status, outHeaders);
  res.end(payload);
}

// ------------------------------------------------------------------ routing

export function createHandler(store, options = {}) {
  const apiUrl = options.apiUrl || API_URL;

  return function handler(req, res) {
    handle(req, res, store, apiUrl).catch((error) => sendError(res, error));
  };
}

async function handle(req, res, store, apiUrl) {
  const url = new URL(req.url || '/', 'http://invites.local');
  const pathname = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (pathname === REGISTRATION_PATH) {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Метод не поддерживается' }, { Allow: 'POST' });
      return;
    }
    if (!allow(`register:${clientIp(req)}`, REGISTER_LIMIT, REGISTER_WINDOW_MS)) {
      sendJson(res, 429, { type: 'OperationFailed' }, { 'Retry-After': '60' });
      return;
    }
    await forwardRegistration(req, res, store, apiUrl);
    return;
  }

  if (pathname === `${BASE}/api/health`) {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (!pathname.startsWith(`${BASE}/api/`)) {
    sendJson(res, 404, { error: 'Не найдено' });
    return;
  }

  if (!allow(`admin:${clientIp(req)}`, ADMIN_LIMIT, ADMIN_WINDOW_MS)) {
    sendJson(res, 429, { error: 'Слишком много запросов' }, { 'Retry-After': '60' });
    return;
  }

  const token = tokenFrom(req);

  // Let the panel ask whether the current session may manage invites without
  // logging a 403 on every page load for ordinary members.
  if (pathname === `${BASE}/api/me` && method === 'GET') {
    const me = await requireUser(token, apiUrl);
    sendJson(res, 200, {
      id: me.id,
      username: me.username,
      displayName: me.display_name || me.username,
      privileged: me.privileged === true,
    });
    return;
  }

  const user = await requirePrivileged(token, apiUrl);

  if (pathname === `${BASE}/api/invites` && method === 'GET') {
    sendJson(res, 200, { invites: await store.list(), now: new Date().toISOString() });
    return;
  }

  if (pathname === `${BASE}/api/invites` && method === 'POST') {
    const params = normalizeCreateInput(await readJson(req));
    const invites = await store.create(params, user);
    sendJson(res, 201, { invites });
    return;
  }

  if (pathname === `${BASE}/api/invites/revoke` && method === 'POST') {
    const body = await readJson(req);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!code || code.length > 64) throw new HttpError(400, 'Некорректный код');
    const deleted = await store.revoke(code);
    if (!deleted) throw new HttpError(404, 'Код не найден');
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: 'Не найдено' });
}

// ------------------------------------------------------------------ startup

export async function start() {
  const client = new MongoClient(MONGO_URL, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 5,
  });
  await client.connect();

  const store = new InviteStore(client.db(MONGO_DB));
  await store.init();

  const server = http.createServer(createHandler(store));
  server.listen(PORT, '0.0.0.0', () => {
    log(`listening on :${PORT}, database ${MONGO_DB}`);
  });

  const shutdown = (signal) => {
    log(`${signal}, shutting down`);
    server.close(() => {
      client.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  start().catch((error) => {
    log(`fatal: ${(error && error.stack) || error}`);
    process.exit(1);
  });
}

export { CODE_RE };
