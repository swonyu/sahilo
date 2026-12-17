import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUsageStore } from './usage.mjs';

test('usage survives restart, bounds heartbeat estimates and expires old records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-usage-'));
  try {
    const filename = join(dir, 'usage.json');
    let now = Date.UTC(2026, 10, 2, 12);
    const store = createUsageStore({ filename, now: () => now });
    await Promise.all([
      store.recordSignIn('owner'),
      store.recordPlayback('owner', { title: 'Sample', state: 'playing' }, 120),
    ]);
    let data = await createUsageStore({ filename, now: () => now }).snapshot();
    assert.equal(data.accounts[0].signIns, 1);
    assert.equal(data.accounts[0].estimatedWatchSeconds, 30);
    now += 8 * 24 * 3600000;
    data = await store.snapshot();
    assert.deepEqual(data.accounts, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('corrupt usage remains available for recovery and is reported as unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-usage-'));
  try {
    const filename = join(dir, 'usage.json');
    await writeFile(filename, 'invalid-original');
    const store = createUsageStore({ filename });
    await store.recordSignIn('owner');
    assert.equal((await store.snapshot()).persistenceError, true);
    assert.equal(await readFile(filename, 'utf8'), 'invalid-original');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
