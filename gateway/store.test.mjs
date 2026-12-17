import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, readdir, stat, symlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { UserStore } from './store.mjs';

const workerSource = `
  const { UserStore } = await import(process.argv[3]);
  const store = new UserStore(process.argv[1]);
  const release = new Promise(resolve => process.once('message', resolve));
  process.send('ready');
  await store.update(process.argv[2], async previous => {
    process.send('entered');
    if (process.argv[4] === 'hold') await release;
    return { count: (previous?.count || 0) + 1 };
  });
  process.disconnect();
`;
function worker(filename, username, hold = false) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      workerSource,
      filename,
      username,
      new URL('./store.mjs', import.meta.url).href,
      hold ? 'hold' : 'go',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let entered = false,
    readyResolve,
    enteredResolve,
    errors = '';
  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });
  const entry = new Promise((resolve) => {
    enteredResolve = resolve;
  });
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  child.on('message', (value) => {
    if (value === 'ready') readyResolve();
    if (value === 'entered') {
      entered = true;
      enteredResolve();
    }
  });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`Synthetic writer failed (${code}): ${errors}`)),
    );
  });
  done.catch(() => {});
  return {
    child,
    ready,
    entry,
    done,
    get entered() {
      return entered;
    },
  };
}

test(
  'independent processes preserve unrelated updates and observe latest same-user data',
  { timeout: 15_000 },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'stremio-store-'));
    const filename = path.join(dir, 'users.json');
    const children = [];
    try {
      for (const secondUsername of ['viewer', 'owner']) {
        const first = worker(filename, 'owner', true);
        children.push(first.child);
        await first.entry;
        const second = worker(filename, secondUsername);
        children.push(second.child);
        await second.ready;
        await delay(100);
        assert.equal(
          second.entered,
          false,
          'second process must not enter the transaction while first holds it',
        );
        first.child.send('release');
        await Promise.all([first.done, second.done]);
      }
      const store = new UserStore(filename);
      assert.deepEqual(await store.get('owner'), { count: 3 });
      assert.deepEqual(await store.get('viewer'), { count: 1 });
      assert.deepEqual(await readdir(dir), ['users.json']);
      if (process.platform !== 'win32') assert.equal((await stat(filename)).mode & 0o777, 0o600);
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill();
      await Promise.all(
        children.map((child) =>
          child.exitCode !== null ? null : new Promise((resolve) => child.once('exit', resolve)),
        ),
      );
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test('failed callbacks release locks; stale locks time out without calling the operation or changing data', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stremio-store-'));
  const filename = path.join(dir, 'users.json');
  try {
    const store = new UserStore(filename, { lockTimeoutMs: 80 });
    await store.update('owner', () => ({ revision: 'current' }));
    await assert.rejects(
      store.update('owner', () => {
        throw new Error('synthetic conflict');
      }),
      /synthetic conflict/,
    );
    await new UserStore(filename).update('viewer', () => ({ revision: 'viewer' }));
    await mkdir(`${filename}.lock`, { mode: 0o700 });
    let called = false;
    await assert.rejects(
      store.update('owner', () => {
        called = true;
        return null;
      }),
      { status: 503 },
    );
    assert.equal(called, false);
    assert.deepEqual(await store.get('owner'), { revision: 'current' });
    // Deliberate recovery only after every synthetic writer has stopped.
    await rm(`${filename}.lock`, { recursive: true });
    await store.update('owner', () => ({ revision: 'new' }));
    assert.deepEqual(await store.get('owner'), { revision: 'new' });
    assert.deepEqual(await readdir(dir), ['users.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('independent instances reject a stale same-user revision under the lock', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stremio-store-'));
  const filename = path.join(dir, 'users.json');
  try {
    const a = new UserStore(filename),
      b = new UserStore(filename);
    await a.update('owner', () => ({ revision: 'old' }));
    let release, entered;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const entry = new Promise((resolve) => {
      entered = resolve;
    });
    const first = a.update('owner', async () => {
      entered();
      await gate;
      return { revision: 'new' };
    });
    await entry;
    const second = b.update('owner', (previous) => {
      if (previous.revision !== 'old') throw new Error('conflict');
      return { revision: 'stale' };
    });
    release();
    await first;
    await assert.rejects(second, /conflict/);
    assert.deepEqual(await b.get('owner'), { revision: 'new' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  'symlink database aliases are rejected instead of bypassing the transaction lock',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'stremio-store-'));
    try {
      const filename = path.join(dir, 'users.json'),
        alias = path.join(dir, 'alias.json');
      await new UserStore(filename).update('owner', () => ({ revision: 'current' }));
      await symlink(filename, alias);
      await assert.rejects(
        new UserStore(alias).update('owner', () => null),
        /symbolic link/,
      );
      assert.deepEqual(await new UserStore(filename).get('owner'), { revision: 'current' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test('CLI rotation preserves profile and recovery metadata without changing account identity', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stremio-rotate-'));
  try {
    const store = new UserStore(path.join(dir, 'users.json'));
    const previous = { algorithm: 'scrypt-v1', salt: '0'.repeat(48), hash: '0'.repeat(128),
      profileMarker: 'synthetic-marker', revision: 'synthetic-old-revision', avatar: 'anime-4',
      recoveryData: { verifiedEmail: 'test@example.test', verifiedAt: '2026-01-01T00:00:00Z' } };
    await store.update('viewer', () => previous);
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [new URL('./users.mjs', import.meta.url).pathname,
        'rotate', 'viewer', path.join(dir, 'private-test-output.json')],
        { env: { ...process.env, USERS_FILE: store.filename }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { output += data; });
      child.on('error', reject);
      child.on('exit', code => {
        try { assert.equal(code, 0); assert.doesNotMatch(output, /test@example|synthetic-marker/); resolve(); }
        catch (error) { reject(error); }
      });
    });
    const current = await store.get('viewer');
    assert.equal(current.profileMarker, previous.profileMarker);
    assert.equal(current.avatar, previous.avatar);
    assert.deepEqual(current.recoveryData, previous.recoveryData);
    assert.notEqual(current.revision, previous.revision);
    assert.notEqual(current.hash, previous.hash);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
