import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';

const source = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const expressDirectory = dirname(require.resolve('express/package.json'));
const headers = { 'X-Fixture-User': 'alice' };

async function fixture(t, hidden, additions = []) {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'streamio-avatar-path-')));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const gateway = hidden ? join(temporary, '.codex', 'checkout', 'gateway') : join(temporary, 'gateway');
  const assets = join(gateway, 'account-assets');
  await mkdir(join(assets, 'portraits'), { recursive: true });
  await mkdir(join(gateway, 'node_modules'));
  // Copy the real modules and existing asset, rather than importing through a
  // symlink that Node could resolve outside the hidden checkout ancestor.
  for (const filename of ['avatar-gallery.mjs', 'avatar-catalog.mjs', 'avatar-availability.mjs',
    'account-assets/avatar-catalog.json', 'account-assets/avatar-picker.js', 'account-assets/avatar-picker.css',
    'account-assets/portraits/pokemon-1.png']) {
    await copyFile(join(source, filename), join(gateway, filename));
  }
  if (additions.length) {
    const filename = join(assets, 'avatar-catalog.json');
    const existing = JSON.parse(await readFile(filename, 'utf8'));
    await writeFile(filename, JSON.stringify([...existing, ...additions]));
  }
  await symlink(expressDirectory, join(gateway, 'node_modules', 'express'), 'dir');
  await writeFile(join(assets, '.path-fixture'), 'synthetic hidden fixture');
  await writeFile(join(assets, 'portraits', 'unlisted.png'), 'synthetic unlisted fixture');
  await writeFile(join(gateway, 'outside.txt'), 'synthetic outside fixture');
  const { mountAvatarGallery, avatarPickerMarkup } = await import(pathToFileURL(join(gateway, 'avatar-gallery.mjs')).href);
  const catalog = await import(pathToFileURL(join(gateway, 'avatar-catalog.mjs')).href);
  const app = express();
  const requireAuth = (req, res, next) => req.get('X-Fixture-User') === 'alice' ? next() : res.status(401).end();
  mountAvatarGallery(app, { requireAuth, originCheck: (_req, _res, next) => next(), store: { filename: join(gateway, 'users.json') } });
  app.use((_req, res) => res.status(404).end());
  app.use((error, _req, res, _next) => res.status(error.status || 500).end());
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { gateway, assets, catalog, mountAvatarGallery, avatarPickerMarkup,
    request: (path, options = {}) => fetch(base + path, { ...options, redirect: 'manual' }) };
}

test('Commons choices cannot leak into legacy or TVmaze-only catalogues and retain saved credits', async t => {
  // Synthetic metadata using a pre-existing local fixture image, not a real acquisition.
  const item = { id: 'character-99999999', name: 'Synthetic adult actor', category: 'celebrities', collection: 'Synthetic actors',
    image: '/account-assets/portraits/pokemon-1.png', credit: { provider: 'Wikimedia Commons',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Synthetic_fixture.png', creator: 'Fixture A & B',
      attribution: 'Fixture credit "quoted"', license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      modifications: 'Resized and cropped for this synthetic test' } };
  const f = await fixture(t, false, [item]);
  for (const options of [{}, { tvmazeCredits: true }]) {
    const first = f.catalog.searchAvatars({}, new Set(), options);
    const pages = Array.from({ length: first.pages }, (_, index) => f.catalog.searchAvatars({ page: String(index + 1) }, new Set(), options));
    assert.equal(new Set(pages.flatMap(page => page.items.map(entry => entry.id))).size, 73);
    assert.equal(f.catalog.searchAvatars({ q: 'Synthetic adult actor' }, new Set(), options).total, 0);
    assert.equal(first.collections.some(value => value.name === item.collection), false);
    assert.equal(first.categories.some(value => value.id === 'celebrities'), false);
  }
  for (const [header, total] of [[undefined, 73], ['tvmaze-v1', 73], ['commons-v1', 74], ['commons-v2', 73], ['commons-v1, tvmaze-v1', 73]]) {
    const response = await f.request('/account/avatars.json', { headers: { ...headers, ...(header ? { 'X-Streamio-Avatar-Credits': header } : {}) } });
    assert.equal((await response.json()).total, total);
  }
  const capableHeaders = { ...headers, 'X-Streamio-Avatar-Credits': 'commons-v1' };
  const result = await (await f.request('/account/avatars.json?category=celebrities&q=Synthetic%20adult%20actor', { headers: capableHeaders })).json();
  assert.equal(result.total, 1);
  assert.deepEqual(result.items[0].credit, item.credit);
  const selected = f.avatarPickerMarkup(item.id);
  assert.match(selected, /name="avatar" value="character-99999999"/);
  for (const text of ['Fixture A &amp; B', 'Fixture credit &quot;quoted&quot;', 'CC BY-SA 4.0', 'Resized and cropped for this synthetic test', item.credit.sourceUrl, item.credit.licenseUrl])
    assert.ok(selected.includes(text));
  assert.equal((await f.request('/account/avatar-image/' + item.id, { headers })).status, 200, 'stored IDs are not gated by client capability');
  await writeFile(join(f.gateway, 'avatar-withdrawals.json'), JSON.stringify({ version: 1, withdrawn: [item.id] }), { mode: 0o600 });
  assert.equal((await (await f.request('/account/avatars.json', { headers: capableHeaders })).json()).total, 73);
  assert.equal(f.catalog.validCatalogAvatar(item.id), true);
  assert.match((await f.request('/account/avatar-image/' + item.id, { headers })).headers.get('content-type'), /svg/);
});

for (const hidden of [false, true]) {
  const label = hidden ? '.codex ancestor' : 'ordinary checkout';

  test(`avatar GET and HEAD return the existing image beneath ${label}`, async t => {
    const f = await fixture(t, hidden);
    const bytes = await readFile(join(f.assets, 'portraits', 'pokemon-1.png'));
    for (const method of ['GET', 'HEAD']) {
      const response = await f.request('/account/avatar-image/pokemon-1', { method, headers });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^image\/png/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(Number(response.headers.get('content-length')), bytes.length);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === 'GET' ? bytes : Buffer.alloc(0));
    }
  });

  test(`avatar authentication and ID boundaries remain enforced beneath ${label}`, async t => {
    const f = await fixture(t, hidden);
    for (const method of ['GET', 'HEAD']) {
      assert.equal((await f.request('/account/avatar-image/pokemon-1', { method })).status, 401);
    }
    assert.equal((await f.request('/account/avatar-image/not-listed')).status, 401);
    for (const id of ['not-listed', 'classic-0', 'pokemon-2', 'unlisted', 'unlisted.png', '.path-fixture',
      '%2e%2e%2foutside.txt', '%2e%2e%5coutside.txt', '%252e%252e%252foutside.txt',
      '%2fetc%2fpasswd', 'pokemon-1%00', 'pokemon-1.png']) {
      // pokemon-2 is catalogued but intentionally absent from this fixture;
      // no fallback may serve another image or an out-of-root resource.
      const response = await f.request(`/account/avatar-image/${id}`, { headers });
      assert.equal(response.status, 404, id);
      assert.doesNotMatch(await response.text(), /synthetic (?:hidden|unlisted|outside) fixture/);
    }
  });

  test(`avatar sendFile stays rooted without relaxing dotfile rules beneath ${label}`, async t => {
    const f = await fixture(t, hidden);
    let imageHandler;
    const app = {
      get: (path, ...handlers) => { if (path === '/account/avatar-image/:id') imageHandler = handlers.at(-1); },
      post: () => {},
    };
    f.mountAvatarGallery(app, { requireAuth: () => {}, originCheck: () => {}, store: { filename: join(f.gateway, 'users.json') } });
    let sent;
    const res = { set: () => {}, sendFile: (...args) => { sent = args; } };
    imageHandler({ params: { id: 'pokemon-1' } }, res);
    assert.equal(sent[0], join('portraits', 'pokemon-1.png'));
    assert.equal(resolve(sent[1].root), f.assets);
    assert.notEqual(sent[1].dotfiles, 'allow');
    assert.equal(Object.hasOwn(sent[1], 'dotfiles'), false);
    const sample = f.catalog.getAvatar('pokemon-1');
    for (const image of ['/account-assets/.path-fixture', '/account-assets/portraits/.hidden.png',
      '/account-assets/portraits/../outside.png', '/account-assets/portraits/%2e%2e.png',
      '/account-assets/portraits/..\\outside.png', 'file:///etc/passwd', 'https://example.test/a.png']) {
      assert.throws(() => f.catalog.validateAvatarCatalog([{ ...sample, image }]), image);
    }
  });
}
