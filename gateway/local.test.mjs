import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { localPort } from './local.mjs';
import { localPolicy, providerFetch, remoteSourcesEnabled } from './provider-policy.mjs';
import { requestPdf } from './books.mjs';
import { verifiedAsset, assetReady } from './integrations/book-assets.mjs';

test('local ports have explicit numeric bounds and the CSP permits local readers', () => {
  assert.equal(localPort(undefined, 8080), 8080);
  assert.equal(localPort('8081'), 8081);
  for (const value of ['0', '-1', '1023', '65536', 'localhost:8080', '008080', '8080.0', ' 8080'])
    assert.throws(() => localPort(value));
  for (const directive of ["font-src 'self'", "worker-src 'self' blob:", "connect-src 'self'", "'wasm-unsafe-eval'"])
    assert.ok(localPolicy.includes(directive));
  assert.doesNotMatch(localPolicy, /https?:|\*/);
});

test('remote transport requires explicit opt-in before fetch, DNS or HTTP', async t => {
  const before = process.env.SAHILO_ALLOW_REMOTE;
  t.after(() => {
    if (before === undefined) delete process.env.SAHILO_ALLOW_REMOTE;
    else process.env.SAHILO_ALLOW_REMOTE = before;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => 'synthetic');
  const transport = t.mock.method(https, 'get', () => assert.fail('unexpected provider traffic'));
  for (const value of ['', '0', 'true', 'yes']) {
    process.env.SAHILO_ALLOW_REMOTE = value;
    assert.equal(remoteSourcesEnabled(), false);
    await assert.rejects(providerFetch('https://provider.invalid/'), /remote_sources_disabled/);
    await assert.rejects(requestPdf(new URL('https://provider.invalid/book.pdf'), {}), /remote_sources_disabled/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(transport.mock.callCount(), 0);
  process.env.SAHILO_ALLOW_REMOTE = '1';
  assert.equal(await providerFetch('https://provider.invalid/'), 'synthetic');
  assert.equal(fetch.mock.callCount(), 1);
});

test('optional assets require a regular file matching the exact length and digest', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sahilo-asset-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture'), linked = join(dir, 'symlink');
  const bytes = Buffer.from('synthetic document');
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(assetReady(path, bytes.length, digest), false);
  await writeFile(path, bytes);
  assert.deepEqual(verifiedAsset(path, bytes.length, digest), bytes);
  await symlink(path, linked);
  for (const [file, size, hash] of [[linked, bytes.length, digest], [dir, bytes.length, digest],
    [path, bytes.length + 1, digest], [path, bytes.length, '0'.repeat(64)], [path, 0, digest]])
    assert.equal(assetReady(file, size, hash), false);
  await writeFile(path, Buffer.alloc(bytes.length));
  assert.equal(assetReady(path, bytes.length, digest), false);
});
