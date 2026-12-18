import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mountVotes, validatePoll } from './votes.mjs';

const ORIGIN = 'https://sahilo.example';
const nominee = (id, extra = {}) => ({ id, title: `Song ${id}`, artist: `Artist ${id}`,
  previewUrl: `https://audio-ssl.itunes.apple.com/itunes-assets/${id}.m4a`, openUrl: `https://music.apple.com/song/${id}`, ...extra });
const POLL = { id: 'song-2026', title: 'Song of the year', nominees: [nominee('a'), nominee('b', { previewStart: 12 }), nominee('c')] };

async function start(poll = POLL, options = {}) {
  const dir = options.dir || await mkdtemp(path.join(tmpdir(), 'votes-'));
  const pollFile = path.join(dir, 'nominations.json');
  const votesFile = path.join(dir, 'votes', 'votes.json');
  if (poll) await writeFile(pollFile, JSON.stringify(poll));
  const app = express();
  app.use((req, _res, next) => { const user = req.headers['x-test-user']; req.auth = user ? { username: user, accountId: req.headers['x-test-identity'] ?? createHash('sha256').update(user).digest('hex') } : null; next(); });
  const requireAuth = (req, res, next) => (req.auth ? next() : res.status(401).send('Sign in required.'));
  const originCheck = (req, res, next) => (req.headers.origin === ORIGIN ? next() : res.status(403).send('Request origin rejected.'));
  mountVotes(app, { requireAuth, originCheck, owners: new Set(['owner']), pollFile, votesFile, now: options.now });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  assert.equal(server.address().address, '127.0.0.1', 'synthetic test accounts stay on loopback');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, url, { user = 'viewer1', identity, body, origin = ORIGIN } = {}) => fetch(base + url, { method,
    headers: { ...(user ? { 'x-test-user': user } : {}), ...(identity !== undefined ? { 'x-test-identity': identity } : {}), ...(origin ? { origin } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  return { call, pollFile, votesFile, dir, close: async () => { await new Promise(resolve => server.close(resolve)); if (!options.dir) await rm(dir, { recursive: true, force: true }); } };
}

test('poll validation requires exactly three safe nominees with official preview hosts', () => {
  assert.equal(validatePoll(POLL).nominees[1].previewStart, 12);
  assert.equal(validatePoll({ ...POLL, nominees: POLL.nominees.slice(0, 2) }), null);
  assert.equal(validatePoll({ ...POLL, nominees: [nominee('a'), nominee('a'), nominee('c')] }), null, 'duplicate ids');
  assert.equal(validatePoll({ ...POLL, nominees: [nominee('a', { previewUrl: 'https://evil.example/a.mp3' }), nominee('b'), nominee('c')] }), null);
  assert.equal(validatePoll({ ...POLL, nominees: [nominee('a', { previewUrl: 'http://audio-ssl.itunes.apple.com/a.m4a' }), nominee('b'), nominee('c')] }), null);
  assert.equal(validatePoll({ ...POLL, nominees: [nominee('a', { openUrl: 'javascript:alert(1)' }), nominee('b'), nominee('c')] }), null);
  assert.equal(validatePoll({ ...POLL, nominees: [nominee('a', { previewStart: -1 }), nominee('b'), nominee('c')] }), null);
  assert.equal(validatePoll({ ...POLL, closesAt: '2000-01-01T00:00:00Z' }), null, 'closed polls are hidden');
  assert.ok(validatePoll({ ...POLL, nominees: [nominee('a', { previewUrl: 'https://media.example.org/a.mp3' }), nominee('b'), nominee('c')] },
    { extraHosts: ['media.example.org'] }));
});

test('signed-in viewers see the poll, vote once, and cannot change it', async () => {
  const ctx = await start();
  try {
    assert.equal((await ctx.call('GET', '/votes/current.json', { user: null })).status, 401);
    const before = await (await ctx.call('GET', '/votes/current.json')).json();
    assert.equal(before.vote, null);
    assert.equal(before.poll.nominees.length, 3);
    const vote = await ctx.call('POST', '/votes/current', { body: { pollId: 'song-2026', nomineeId: 'b' } });
    assert.deepEqual([vote.status, (await vote.json()).vote], [200, 'b']);
    assert.equal((await ctx.call('POST', '/votes/current', { body: { pollId: 'song-2026', nomineeId: 'b' } })).status, 200, 'repeat is idempotent');
    const change = await ctx.call('POST', '/votes/current', { body: { pollId: 'song-2026', nomineeId: 'c' } });
    assert.deepEqual([change.status, (await change.json()).code], [409, 'already_voted']);
    assert.equal((await (await ctx.call('GET', '/votes/current.json')).json()).vote, 'b');
    assert.equal((await (await ctx.call('GET', '/votes/current.json', { user: 'viewer2' })).json()).vote, null, 'votes are per account');
    assert.equal((await stat(ctx.votesFile)).mode & 0o777, 0o600);
  } finally { await ctx.close(); }
});

test('cross-origin, unauthenticated and malformed votes are rejected', async () => {
  const ctx = await start();
  try {
    assert.equal((await ctx.call('POST', '/votes/current', { origin: 'https://evil.example', body: { pollId: 'song-2026', nomineeId: 'a' } })).status, 403);
    assert.equal((await ctx.call('POST', '/votes/current', { user: null, body: { pollId: 'song-2026', nomineeId: 'a' } })).status, 401);
    assert.equal((await ctx.call('POST', '/votes/current', { body: { pollId: 'song-2026', nomineeId: 'z' } })).status, 400);
    assert.equal((await ctx.call('POST', '/votes/current', { body: { pollId: 'old-poll', nomineeId: 'a' } })).status, 409);
    assert.equal((await ctx.call('POST', '/votes/current', { body: { pollId: 1, nomineeId: 'a' } })).status, 400);
    await assert.rejects(readFile(ctx.votesFile), 'nothing was written');
  } finally { await ctx.close(); }
});

test('concurrent votes from many accounts are all kept', async () => {
  const ctx = await start();
  try {
    const users = Array.from({ length: 25 }, (_, i) => `viewer${i}`);
    const results = await Promise.all(users.map((user, i) => ctx.call('POST', '/votes/current', { user, body: { pollId: 'song-2026', nomineeId: ['a', 'b', 'c'][i % 3] } })));
    assert.ok(results.every((r) => r.status === 200));
    const forbidden = await ctx.call('GET', '/votes/results.json');
    assert.equal(forbidden.status, 403, 'tallies are owner-only');
    const tally = await (await ctx.call('GET', '/votes/results.json', { user: 'owner' })).json();
    assert.deepEqual(tally.counts, { a: 9, b: 8, c: 8 });
    assert.equal(tally.total, 25);
  } finally { await ctx.close(); }
});

test('no nominations file, or an invalid one, shows nothing', async () => {
  const empty = await start(null);
  try { assert.deepEqual(await (await empty.call('GET', '/votes/current.json')).json(), { poll: null, vote: null }); } finally { await empty.close(); }
  const bad = await start({ id: 'x', title: 'Two only', nominees: [nominee('a'), nominee('b')] });
  try {
    assert.equal((await (await bad.call('GET', '/votes/current.json')).json()).poll, null);
    assert.equal((await bad.call('POST', '/votes/current', { body: { pollId: 'x', nomineeId: 'a' } })).status, 409);
  } finally { await bad.close(); }
});

test('stable account identity survives renames and separates recreated usernames', async () => {
  const ctx = await start();
  try {
    const identity = createHash('sha256').update('stable profile marker').digest('hex');
    const replacement = createHash('sha256').update('replacement profile marker').digest('hex');
    const first = { pollId: POLL.id, nomineeId: 'a' };
    assert.equal((await ctx.call('POST', '/votes/current', { user: 'original-name', identity, body: first })).status, 200);
    const renamed = await ctx.call('POST', '/votes/current', { user: 'renamed', identity, body: { ...first, nomineeId: 'b' } });
    assert.equal(renamed.status, 409);
    assert.equal((await renamed.json()).vote, 'a');
    assert.equal((await ctx.call('POST', '/votes/current', { user: 'original-name', identity: replacement, body: { ...first, nomineeId: 'b' } })).status, 200);
    assert.equal((await ctx.call('POST', '/votes/current', { identity: '', body: first })).status, 401);
    const results = await (await ctx.call('GET', '/votes/results.json', { user: 'owner' })).json();
    assert.deepEqual(results.counts, { a: 1, b: 1, c: 0 });
    assert.doesNotMatch(JSON.stringify(results), /original-name|renamed|stable profile/);
    assert.doesNotMatch(await readFile(ctx.votesFile, 'utf8'), /original-name|renamed|stable profile/);
  } finally { await ctx.close(); }
});

test('two gateway instances serialize ballots through the shared file lock', async () => {
  const one = await start(); const two = await start(POLL, { dir: one.dir });
  try {
    const requests = Array.from({ length: 20 }, (_, i) => (i % 2 ? one : two).call('POST', '/votes/current', {
      user: 'shared-' + i, body: { pollId: POLL.id, nomineeId: ['a', 'b'][i % 2] },
    }));
    assert.ok((await Promise.all(requests)).every(response => response.status === 200));
    const races = await Promise.all([one, two].map((ctx, i) => ctx.call('POST', '/votes/current', {
      user: 'racing-account', body: { pollId: POLL.id, nomineeId: ['b', 'c'][i] },
    })));
    assert.deepEqual(races.map(response => response.status).sort(), [200, 409]);
    assert.equal((await (await one.call('GET', '/votes/results.json', { user: 'owner' })).json()).total, 21);
  } finally { await two.close(); await one.close(); }
});

test('corrupt stored ballots fail closed without resetting or overwriting votes', async () => {
  const ctx = await start();
  try {
    await ctx.call('POST', '/votes/current', { body: { pollId: POLL.id, nomineeId: 'a' } });
    for (const corrupt of ['{truncated', '{"version":1,"users":{"song-2026":{"ballots":null}}}']) {
      await writeFile(ctx.votesFile, corrupt);
      assert.equal((await ctx.call('GET', '/votes/current.json')).status, 503);
      assert.equal((await ctx.call('POST', '/votes/current', { body: { pollId: POLL.id, nomineeId: 'c' } })).status, 503);
      assert.equal(await readFile(ctx.votesFile, 'utf8'), corrupt);
    }
  } finally { await ctx.close(); }
});

test('changed nominees cannot reuse existing ballots and closing is rechecked under the lock', async () => {
  const ctx = await start();
  try {
    await ctx.call('POST', '/votes/current', { body: { pollId: POLL.id, nomineeId: 'a' } });
    const stored = await readFile(ctx.votesFile, 'utf8');
    await writeFile(ctx.pollFile, JSON.stringify({ ...POLL, nominees: [nominee('a', { title: 'A different song' }), nominee('b'), nominee('c')] }));
    const changed = await ctx.call('POST', '/votes/current', { user: 'viewer2', body: { pollId: POLL.id, nomineeId: 'a' } });
    assert.equal(changed.status, 409); assert.equal((await changed.json()).code, 'poll_changed');
    assert.equal(await readFile(ctx.votesFile, 'utf8'), stored);
    await writeFile(ctx.pollFile, JSON.stringify({ ...POLL, closesAt: '2000-01-01T00:00:00Z' }));
    assert.equal((await (await ctx.call('GET', '/votes/current.json')).json()).poll, null);
    assert.equal((await (await ctx.call('GET', '/votes/results.json', { user: 'owner' })).json()).total, 1);
  } finally { await ctx.close(); }
  let tick = 0;
  const closing = await start({ ...POLL, closesAt: '1970-01-01T00:00:01Z' }, { now: () => tick++ === 0 ? 0 : 2000 });
  try {
    const response = await closing.call('POST', '/votes/current', { body: { pollId: POLL.id, nomineeId: 'a' } });
    assert.equal(response.status, 409); assert.equal((await response.json()).code, 'poll_closed');
    await assert.rejects(readFile(closing.votesFile));
  } finally { await closing.close(); }
});

test('poll and song IDs are strings and outbound links remain on recognized music services', () => {
  assert.equal(validatePoll({ ...POLL, id: 123 }), null);
  assert.equal(validatePoll({ ...POLL, nominees: [nominee(123), nominee('b'), nominee('c')] }), null);
  for (const openUrl of ['https://evil.test/song', 'https://127.0.0.1/song', 'https://music.apple.com.evil.test/song', 'https://person:secret@music.apple.com/song']) {
    assert.equal(validatePoll({ ...POLL, nominees: [nominee('a', { openUrl }), nominee('b'), nominee('c')] }), null);
  }
});
