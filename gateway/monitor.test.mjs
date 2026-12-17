import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybackMonitor, sanitizePlayback, createHostReader } from './monitor.mjs';
import os from 'node:os';

const report = {
  tabId: 'a'.repeat(32),
  state: 'playing',
  title: 'Test film',
  width: 1920,
  height: 1080,
};
function fixture() {
  let clock = 100000;
  const sessions = new Map([
    ['session-secret', { username: 'viewer', revision: 'r1', expires: 9e9 }],
  ]);
  const users = { viewer: { revision: 'r1' }, owner: { revision: 'owner-r' } };
  const monitor = createPlaybackMonitor({
    sessions,
    readUsers: async () => ({ users }),
    owners: new Set(['owner']),
    readHost: async () => ({ fixture: true }),
    now: () => clock,
  });
  return {
    monitor,
    sessions,
    users,
    advance: (ms) => {
      clock += ms;
    },
    auth: { key: 'session-secret', username: 'viewer' },
  };
}
test('allowlist drops URLs, credentials, usernames and invalid measurements', () => {
  const data = sanitizePlayback({
    ...report,
    username: 'owner',
    password: 'private',
    cookie: 'private',
    url: 'https://example.test/private-key',
    sourceHost: 'https://example.test/private-key',
    title: 'Title https://example.test/private-key',
    audioTrack: '5983445a-0000-0000-afb0-4132d4d00000',
    volume: -1,
    totalFrames: Infinity,
    deviceCores: 50000,
  });
  assert.equal(data.title, 'Title [redacted]');
  assert.equal(data.audioTrack, '[redacted]');
  assert.equal(data.sourceHost, null);
  assert.equal(data.volume, null);
  assert.equal(data.totalFrames, null);
  assert.equal(data.deviceCores, 1024);
  for (const key of ['username', 'password', 'cookie', 'url']) assert.ok(!(key in data));
  for (const invalid of [
    null,
    [],
    {},
    { ...report, tabId: '../x' },
    { ...report, state: 'invented' },
  ])
    assert.equal(sanitizePlayback(invalid), null);
});
test('concurrent tabs retain server identity; stale, closed and revoked sessions are distinguished', async () => {
  const f = fixture();
  assert.equal(f.monitor.record(f.auth, { ...report, username: 'owner' }, '127.0.0.1'), 204);
  assert.equal(f.monitor.record(f.auth, { ...report, tabId: 'b'.repeat(32) }, '127.0.0.1'), 204);
  let result = await f.monitor.snapshot();
  assert.equal(result.viewers.length, 2);
  assert.equal(result.viewers[0].username, 'viewer');
  assert.equal(result.accounts.find((row) => row.username === 'viewer').signedInSessions, 1);
  assert.ok(!JSON.stringify(result).includes('session-secret'));
  assert.ok(!JSON.stringify(result).includes(report.tabId));
  f.advance(46000);
  assert.equal((await f.monitor.snapshot()).viewers[0].stale, true);
  f.monitor.record(f.auth, { ...report, state: 'closed' }, '127.0.0.1');
  assert.equal((await f.monitor.snapshot()).viewers.length, 1);
  f.users.viewer.revision = 'changed-password';
  result = await f.monitor.snapshot();
  assert.equal(result.viewers.length, 0);
  assert.equal(result.accounts.find((row) => row.username === 'viewer').signedInSessions, 0);
});
test('report rate, event history, tab count and retention are bounded', async () => {
  const f = fixture();
  assert.equal(f.monitor.record(f.auth, report, null), 204);
  assert.equal(f.monitor.record(f.auth, report, null), 429);
  for (let i = 0; i < 25; i++) {
    f.advance(2500);
    f.monitor.record(f.auth, { ...report, state: i % 2 ? 'playing' : 'paused' }, null);
  }
  assert.equal((await f.monitor.snapshot()).viewers[0].events.length, 20);
  for (let i = 1; i < 8; i++)
    assert.equal(
      f.monitor.record(f.auth, { ...report, tabId: i.toString(16).repeat(32) }, null),
      204,
    );
  assert.equal(f.monitor.record(f.auth, { ...report, tabId: 'f'.repeat(32) }, null), 429);
  f.advance(15 * 60000 + 1);
  assert.equal((await f.monitor.snapshot()).viewers.length, 0);
  for (let i = 0; i < 60; i++)
    assert.equal(f.monitor.record(f.auth, { ...report, state: 'closed' }, null), 204);
  assert.equal(f.monitor.record(f.auth, report, null), 429);
});
test('host sampler returns usable OS measurements and coalesces concurrent reads', async () => {
  const read = createHostReader({ dataDirectory: os.tmpdir() });
  const [a, b] = await Promise.all([read(), read()]);
  assert.strictEqual(a, b);
  assert.ok(a.memoryTotalBytes > 0);
  assert.ok(a.logicalCores > 0);
  assert.equal(a.cpuBusyPercent, null);
  assert.equal(a.receivedBytesPerSecond, null);
  assert.ok(a.diskTotalBytes > 0);
});
