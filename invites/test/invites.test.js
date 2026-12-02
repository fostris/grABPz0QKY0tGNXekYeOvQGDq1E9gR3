import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CODE_RE,
  generateCode,
  inviteStatus,
  normalizeCreateInput,
  serializeInvite,
} from '../server.js';

test('generateCode returns the same shape as the shell script', () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(generateCode(), CODE_RE);
  }
  assert.notEqual(generateCode(), generateCode());
});

test('normalizeCreateInput applies safe defaults', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  assert.deepEqual(normalizeCreateInput({}, now), {
    count: 1,
    maxUses: 1,
    expiresAt: null,
    note: '',
  });
});

test('normalizeCreateInput clamps counts and builds expiry', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const input = normalizeCreateInput(
    { count: 500, maxUses: 1000, expiresInHours: 24, note: '  другу  ' },
    now,
  );
  assert.equal(input.count, 20);
  assert.equal(input.maxUses, 100);
  assert.equal(input.note, 'другу');
  assert.equal(input.expiresAt.toISOString(), new Date(now + 24 * 60 * 60 * 1000).toISOString());
});

test('normalizeCreateInput rejects impossible expiry', () => {
  assert.throws(() => normalizeCreateInput({ expiresInHours: 0 }));
  assert.throws(() => normalizeCreateInput({ expiresInHours: -1 }));
  assert.throws(() => normalizeCreateInput({ expiresInHours: 'soon' }));
});

test('inviteStatus covers free, partial, used and expired', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  assert.equal(inviteStatus({ uses: 0, max_uses: 1 }, now), 'free');
  assert.equal(inviteStatus({ uses: 1, max_uses: 3 }, now), 'partial');
  assert.equal(inviteStatus({ uses: 1, max_uses: 1, used: true }, now), 'used');
  assert.equal(
    inviteStatus({ uses: 0, max_uses: 1, expires_at: new Date(now - 1000) }, now),
    'expired',
  );
});

test('legacy invites without counters are read as single-use', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const free = serializeInvite({ _id: 'aaaa-bbbb-cccc', used: false, claimed_by: null }, new Map(), now);
  assert.equal(free.status, 'free');
  assert.equal(free.uses, 0);
  assert.equal(free.maxUses, 1);

  const used = serializeInvite({ _id: 'aaaa-bbbb-cccc', used: true, claimed_by: 'user' }, new Map(), now);
  assert.equal(used.status, 'used');
  assert.equal(used.uses, 1);
  assert.equal(used.maxUses, 1);
});

test('serializeInvite adds the claimant display name without leaking collections', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const users = new Map([['u1', { username: 'nick', display_name: 'Ник' }]]);
  const invite = serializeInvite(
    {
      _id: 'aaaa-bbbb-cccc',
      uses: 1,
      max_uses: 3,
      claimed_by: 'u1',
      created_at: new Date(now - 5000),
      expires_at: new Date(now + 5000),
      note: 'тест',
    },
    users,
    now,
  );

  assert.equal(invite.status, 'partial');
  assert.equal(invite.claimedByName, 'Ник');
  assert.equal(invite.note, 'тест');
  assert.equal(invite.createdAt, new Date(now - 5000).toISOString());
  assert.equal(invite.expiresAt, new Date(now + 5000).toISOString());
});
