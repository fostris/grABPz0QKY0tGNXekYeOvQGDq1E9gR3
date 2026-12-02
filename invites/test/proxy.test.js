import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createHandler } from '../server.js';

function listen(handler) {
  return new Promise((resolve) => {
    const server = handler instanceof http.Server ? handler : http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function close(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

function readAll(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function fakeApi(options = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === '/users/@me') {
      json(res, 200, {
        id: 'owner',
        username: 'owner',
        display_name: 'Владелец',
        privileged: options.privileged === true,
      });
      return;
    }

    if (req.url === '/auth/account/create' && req.method === 'POST') {
      const body = await readAll(req);
      calls.push({ url: req.url, body, headers: req.headers });
      if (options.fail) {
        json(res, 400, { type: 'IncorrectData', with: 'email' });
      } else {
        res.writeHead(204);
        res.end();
      }
      return;
    }

    json(res, 404, { type: 'NotFound' });
  });

  const { origin } = await listen(server);
  return { server, origin, calls };
}

function fakeStore(overrides = {}) {
  const calls = { consume: [], rollback: [], create: [], revoke: [] };
  return {
    calls,
    async consume(code) {
      calls.consume.push(code);
      return overrides.consume ? overrides.consume(code) : { ok: true };
    },
    async rollback(code) {
      calls.rollback.push(code);
    },
    async list() {
      return [
        {
          code: 'aaaa-bbbb-cccc',
          status: 'free',
          uses: 0,
          maxUses: 1,
          expiresAt: null,
          claimedByName: null,
          createdAt: null,
          note: '',
        },
      ];
    },
    async create(params, user) {
      calls.create.push({ params, user });
      return [{ code: 'dddd-eeee-ffff', status: 'free', uses: 0, maxUses: 1 }];
    },
    async revoke(code) {
      calls.revoke.push(code);
      return 1;
    },
  };
}

test('registration consumes the code and forwards the request', async () => {
  const api = await fakeApi();
  const store = fakeStore();
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const response = await fetch(`${app.origin}/api/auth/account/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.10',
        'User-Agent': 'test',
      },
      body: JSON.stringify({ email: 'a@example.com', password: 'Secret123!', invite: 'aaaa-bbbb-cccc' }),
    });

    assert.equal(response.status, 204);
    assert.deepEqual(store.calls.consume, ['aaaa-bbbb-cccc']);
    assert.deepEqual(store.calls.rollback, []);
    assert.equal(api.calls.length, 1);
    assert.deepEqual(JSON.parse(api.calls[0].body), {
      email: 'a@example.com',
      password: 'Secret123!',
      invite: 'aaaa-bbbb-cccc',
    });
    assert.equal(api.calls[0].headers['x-forwarded-for'], '203.0.113.10');
  } finally {
    await close(app.server);
    await close(api.server);
  }
});

test('an invalid code is rejected before the API is called', async () => {
  const api = await fakeApi();
  const store = fakeStore({ consume: () => ({ ok: false, reason: 'expired' }) });
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const response = await fetch(`${app.origin}/api/auth/account/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com', password: 'Secret123!', invite: 'aaaa-bbbb-cccc' }),
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { type: 'InvalidInvite' });
    assert.equal(api.calls.length, 0);
  } finally {
    await close(app.server);
    await close(api.server);
  }
});

test('a failed API call rolls the use back', async () => {
  const api = await fakeApi({ fail: true });
  const store = fakeStore();
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const response = await fetch(`${app.origin}/api/auth/account/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com', password: 'Secret123!', invite: 'aaaa-bbbb-cccc' }),
    });

    assert.equal(response.status, 400);
    assert.deepEqual(store.calls.consume, ['aaaa-bbbb-cccc']);
    assert.deepEqual(store.calls.rollback, ['aaaa-bbbb-cccc']);
    assert.equal(api.calls.length, 1);
  } finally {
    await close(app.server);
    await close(api.server);
  }
});

test('the panel API is closed without a session', async () => {
  const api = await fakeApi({ privileged: true });
  const store = fakeStore();
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const response = await fetch(`${app.origin}/invites/api/invites`);
    assert.equal(response.status, 401);
  } finally {
    await close(app.server);
    await close(api.server);
  }
});

test('me answers 200 with privileged=false for an ordinary session', async () => {
  const api = await fakeApi({ privileged: false });
  const store = fakeStore();
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const response = await fetch(`${app.origin}/invites/api/me`, {
      headers: { 'X-Session-Token': 'ordinary-user-token' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      id: 'owner',
      username: 'owner',
      displayName: 'Владелец',
      privileged: false,
    });
  } finally {
    await close(app.server);
    await close(api.server);
  }
});

test('a non-privileged session cannot list or create invites', async () => {
  const api = await fakeApi({ privileged: false });
  const store = fakeStore();
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const response = await fetch(`${app.origin}/invites/api/invites`, {
      headers: { 'X-Session-Token': 'ordinary-user-token' },
    });
    assert.equal(response.status, 403);
    assert.equal(store.calls.create.length, 0);
  } finally {
    await close(app.server);
    await close(api.server);
  }
});

test('the owner can list and create invites', async () => {
  const api = await fakeApi({ privileged: true });
  const store = fakeStore();
  const app = await listen(createHandler(store, { apiUrl: api.origin }));

  try {
    const list = await fetch(`${app.origin}/invites/api/invites`, {
      headers: { 'X-Session-Token': 'owner-token' },
    });
    assert.equal(list.status, 200);
    const listed = await list.json();
    assert.equal(listed.invites[0].code, 'aaaa-bbbb-cccc');

    const created = await fetch(`${app.origin}/invites/api/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session-Token': 'owner-token' },
      body: JSON.stringify({ count: 1, maxUses: 3, expiresInHours: 24, note: 'другу' }),
    });
    assert.equal(created.status, 201);
    assert.equal(store.calls.create.length, 1);
    assert.equal(store.calls.create[0].params.maxUses, 3);
    assert.equal(store.calls.create[0].user.id, 'owner');
  } finally {
    await close(app.server);
    await close(api.server);
  }
});
