import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { mkdtemp, rm, writeFile, symlink, unlink, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UserStore } from './store.mjs';
import { mountAccountProfile, validAvatar } from './account-profile.mjs';
import { avatarCatalog, getAvatar, searchAvatars, validateAvatarCatalog } from './avatar-catalog.mjs';
import { avatarPickerMarkup, avatarAssetTags } from './avatar-gallery.mjs';

const commonsFixture = {
  id: 'character-99999999', name: 'Synthetic adult actor', category: 'celebrities', collection: 'Synthetic actors',
  image: '/account-assets/portraits/commons-fixture.jpg', credit: { provider: 'Wikimedia Commons',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Synthetic_portrait.jpg', creator: 'Fixture A & B',
    attribution: 'Photograph by Fixture A & B', license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    modifications: 'Resized and cropped for this synthetic test' },
};

test('Commons credit requires bounded plaintext, an exact file source and a matching supported license', () => {
  assert.deepEqual(validateAvatarCatalog([commonsFixture])[0].credit, commonsFixture.credit);
  for (const [license, licenseUrl] of [['CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/'],
    ['CC BY 2.0', 'https://creativecommons.org/licenses/by/2.0/'], ['CC BY-SA 2.5', 'https://creativecommons.org/licenses/by-sa/2.5/'],
    ['CC BY 3.0', 'https://creativecommons.org/licenses/by/3.0/'], ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/']])
    assert.doesNotThrow(() => validateAvatarCatalog([{ ...commonsFixture, credit: { ...commonsFixture.credit, license, licenseUrl } }]));
  const invalid = [
    { provider: 'Unreviewed' }, { creator: '' }, { creator: 'a'.repeat(301) }, { attribution: 'a'.repeat(1201) },
    { attribution: '<img src=x onerror=alert(1)>' }, { modifications: 'line\nline' }, { modifications: 'a'.repeat(301) },
    { sourceUrl: 'https://commons.wikimedia.org.evil.test/wiki/File:Photo.jpg' },
    { sourceUrl: 'https://user:pass@commons.wikimedia.org/wiki/File:Photo.jpg' },
    { sourceUrl: 'https://commons.wikimedia.org:8443/wiki/File:Photo.jpg' },
    { sourceUrl: 'https://commons.wikimedia.org/wiki/File:Photo.jpg?redirect=evil' },
    { sourceUrl: 'https://commons.wikimedia.org/wiki/User:Someone' },
    { sourceUrl: 'https://commons.wikimedia.org/wiki/File:%3Cscript%3E' },
    { sourceUrl: 'javascript:alert(1)' }, { sourceUrl: 'https://commons.wikimedia.org/wiki/File:%ZZ' },
    { license: 'CC BY-NC 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' },
    { license: 'CC BY-ND 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nd/4.0/' },
    { license: 'GFDL' }, { licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/' },
    { license: 'CC BY 3.0', licenseUrl: 'https://creativecommons.org/licenses/by/3.0/kr/' },
  ];
  for (const patch of invalid) assert.throws(() => validateAvatarCatalog([{ ...commonsFixture, credit: { ...commonsFixture.credit, ...patch } }]));
  assert.throws(() => validateAvatarCatalog([{ ...commonsFixture, credit: undefined }]));
});

test('Commons browser credits render safely in choices and remain accessible after selection', async () => {
  function node(tag = 'span') {
    const value = { tag, children: [], listeners: {}, attributes: {}, style: {}, value: '', textContent: '',
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children.flatMap(child => child.tag === 'fragment' ? child.children : [child]); },
      setAttribute(key, text) { this.attributes[key] = text; }, removeAttribute(key) { delete this.attributes[key]; },
      addEventListener(key, listener) { this.listeners[key] = listener; },
      querySelectorAll() { return descendants(this).filter(child => child.tag === 'button'); },
    };
    Object.defineProperty(value, 'innerHTML', { set() { throw Error('raw HTML is forbidden'); } });
    return value;
  }
  const descendants = parent => parent.children.flatMap(child => [child, ...descendants(child)]);
  const slots = new Map();
  const root = node(); root.querySelector = selector => {
    if (!slots.has(selector)) slots.set(selector, node()); return slots.get(selector);
  };
  root.querySelectorAll = () => []; root.closest = () => null;
  const item = { ...commonsFixture, image: '/account/avatar-image/' + commonsFixture.id };
  runInNewContext(await readFile(new URL('./account-assets/avatar-picker.js', import.meta.url), 'utf8'), {
    document: { querySelectorAll: () => [root], createElement: node, createDocumentFragment: () => node('fragment') },
    window: { addEventListener() {} }, AbortController, URLSearchParams, URL,
    Option: function (label, value) { const option = node('option'); option.textContent = label; option.value = value; return option; },
    fetch: async () => ({ ok: true, json: async () => ({ items: [item], collections: [], total: 1, page: 1, pages: 1 }) }),
  });
  await new Promise(resolve => setImmediate(resolve));
  const grid = slots.get('[data-avatar-grid]');
  assert.equal(slots.get('[data-avatar-status]').textContent, '1 picture');
  const disclosure = descendants(grid).find(child => child.tag === 'details');
  assert.ok(disclosure, 'Commons grid credits use native disclosure');
  assert.equal(disclosure.open, undefined, 'disclosure starts collapsed');
  const summary = disclosure.children.find(child => child.tag === 'summary');
  assert.equal(summary.textContent, 'Photo credits');
  assert.equal(summary.attributes['aria-label'], 'Photo credits for ' + item.name);
  const links = descendants(grid).filter(child => child.tag === 'a');
  assert.deepEqual(links.map(link => link.href), [item.credit.sourceUrl, item.credit.licenseUrl]);
  assert.ok(links.every(link => link.rel === 'noopener noreferrer' && link.target === '_blank'));
  descendants(grid).find(child => child.tag === 'button').listeners.click();
  assert.equal(slots.get('[data-avatar-value]').value, item.id);
  const selected = descendants(slots.get('[data-avatar-credit]'));
  assert.equal(selected.some(child => child.tag === 'details'), true, 'selected attribution uses the same compact native disclosure');
  assert.ok(selected.some(child => child.tag === 'summary' && child.attributes['aria-label'] === 'Photo credits for ' + item.name));
  assert.ok(selected.some(child => child.textContent === 'Photo: ' + item.credit.creator));
  assert.ok(selected.some(child => child.textContent === item.credit.attribution));
  assert.ok(selected.some(child => child.textContent === item.credit.modifications));
  assert.deepEqual(selected.filter(child => child.tag === 'a').map(link => link.href), [item.credit.sourceUrl, item.credit.licenseUrl]);
});

test('catalog keeps original IDs and validates file paths and IDs before use', () => {
  assert.ok(avatarCatalog.length === 73);
  assert.equal(new Set(avatarCatalog.map(item => item.id)).size, avatarCatalog.length);
  for (const set of ['classic', 'anime']) for (let i = 0; i < 16; i++) assert.equal(validAvatar(`${set}-${i}`), true);
  assert.equal(getAvatar('classic-0').name, 'Horizon 1');
  assert.equal(getAvatar('pokemon-1').name, 'Orbit 1');
  assert.equal(validAvatar('pokemon-9999999'), false);
  assert.equal(validAvatar('../../users.json'), false);
  const sample = { id: 'pokemon-1', name: 'Orbit 1', category: 'games', collection: 'Orbit', image: '/account-assets/portraits/pokemon-1.png' };
  assert.throws(() => validateAvatarCatalog([sample, sample]));
  for (const image of ['https://example.com/avatar.png', '/account-assets/../users.json', '/account-assets/portraits/%2e%2e.png'])
    assert.throws(() => validateAvatarCatalog([{ ...sample, image }]));
  assert.throws(() => validateAvatarCatalog([{ ...sample, id: '<script>' }]));
});

test('search is named, accent-insensitive, filtered and bounded to 36 items', () => {
  const first = searchAvatars();
  const second = searchAvatars({ page: '2' });
  assert.equal(first.items.length, 36);
  assert.equal(second.items.length, 36);
  assert.ok(first.items.some(item => item.id.startsWith('anilist-')));
  assert.ok(first.items.some(item => item.id === 'pokemon-25'));
  assert.ok(first.items.some(item => item.category === 'originals'));
  assert.equal(first.items.some(a => second.items.some(b => a.id === b.id)), false);
  const match = searchAvatars({ q: 'comete' });
  assert.equal(match.items[0].name, 'Comète');
  assert.equal(searchAvatars({ category: 'games', collection: 'Orbit' }).total, 25);
  assert.equal(searchAvatars({ category: 'originals' }).total, 32);
  const empty = searchAvatars({ q: 'no-such-character-xyz' });
  assert.equal(empty.total, 0);
  assert.equal(empty.items.length, 0);
  const last = searchAvatars({ page: '99999' });
  assert.equal(last.page, last.pages);
  assert.ok(last.items.length <= 36);
  assert.ok(first.items.every(item => !item.image || item.image.startsWith('/account/avatar-image/')));
});

test('picker markup uses one hidden selection and bounded controls, without nested forms', () => {
  const markup = avatarPickerMarkup('pokemon-25');
  assert.match(markup, /name="avatar" value="pokemon-25"/);
  assert.match(markup, /Orbit 25/);
  assert.match(markup, /type="search"/);
  assert.equal((markup.match(/<form/g) || []).length, 0);
  assert.equal((markup.match(/data-avatar-category=/g) || []).length, 7);
  assert.ok(markup.length < 6000);
});

test('all original geometric avatars are discoverable exactly once across pages', () => {
  const first = searchAvatars();
  const pages = Array.from({ length: first.pages }, (_, i) => searchAvatars({ page: String(i + 1) }));
  assert.equal(first.total, 73);
  assert.deepEqual(pages.flatMap(page => page.items.map(item => item.id)).sort(), avatarCatalog.map(item => item.id).sort());
});

test('client credit support leaves uncredited choices unchanged and respects withdrawals', async () => {
  const f = await fixture();
  try {
    const added = getAvatar('anilist-1');
    await f.store.update('alice', current => ({ ...current, avatar: added.id }));
    for (const header of [undefined, 'tvmaze-v2', 'TVMAZE-V1', 'tvmaze-v1, other']) {
      const response = await f.request('/account/avatars.json', { headers: { ...f.headers, ...(header ? { 'X-Streamio-Avatar-Credits': header } : {}) } });
      assert.match(response.headers.get('vary'), /X-Streamio-Avatar-Credits/i);
      assert.equal((await response.json()).total, 73);
    }
    const capable = { ...f.headers, 'X-Streamio-Avatar-Credits': 'tvmaze-v1' };
    assert.equal((await (await f.request('/account/avatars.json', { headers: capable })).json()).total, 73);
    assert.equal((await (await f.request('/account/profile.json', { headers: f.headers })).json()).avatar, added.id);
    assert.equal((await f.request('/account/avatar-image/' + added.id, { headers: f.headers })).status, 200);
    await writeFile(join(f.dir, 'avatar-withdrawals.json'), JSON.stringify({ version: 1, withdrawn: ['pokemon-1', added.id] }), { mode: 0o600 });
    assert.equal((await (await f.request('/account/avatars.json', { headers: f.headers })).json()).total, 71);
    assert.equal((await (await f.request('/account/avatars.json', { headers: capable })).json()).total, 71);
    assert.equal((await f.store.get('alice')).avatar, added.id);
  } finally { await f.cleanup(); }
});

test('shared picker tags use actual asset hashes and the running picker advertises credit support', async () => {
  const f = await fixture();
  try {
    for (const extension of ['js', 'css']) {
      const bytes = await readFile(new URL('./account-assets/avatar-picker.' + extension, import.meta.url));
      const url = '/account-assets/avatar-picker.' + extension + '?v=' + createHash('sha256').update(bytes).digest('hex');
      assert.ok(avatarAssetTags.includes('"' + url + '"'));
      const response = await f.request(url, { headers: f.headers });
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    }
    let request;
    const element = { value: '', addEventListener() {} };
    const root = { querySelector: () => element, querySelectorAll: () => [], setAttribute() {}, closest: () => null };
    runInNewContext(await readFile(new URL('./account-assets/avatar-picker.js', import.meta.url), 'utf8'), {
      document: { querySelectorAll: () => [root] }, window: { addEventListener() {} }, AbortController, URLSearchParams,
      fetch: (url, options) => { request = { url, options }; return new Promise(() => {}); },
    });
    assert.match(request.url, /^\/account\/avatars\.json\?/);
    assert.equal(request.options.headers['X-Streamio-Avatar-Credits'], 'commons-v1');
  } finally { await f.cleanup(); }
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-avatar-gallery-'));
  const store = new UserStore(join(dir, 'users.json'));
  await store.update('alice', () => ({ revision: 'revision-a', profileMarker: 'identity-a', avatar: 'classic-0', hash: 'unchanged' }));
  await store.update('bob', () => ({ revision: 'revision-b', profileMarker: 'identity-b', avatar: 'anime-0', hash: 'unchanged-b' }));
  const app = express();
  const requireAuth = (req, res, next) => {
    if (req.get('X-Fixture-User') !== 'alice') return res.status(401).end();
    req.auth = { username: 'alice', revision: req.get('X-Fixture-Revision') || 'revision-a' };
    next();
  };
  const originCheck = (req, res, next) => req.get('Origin') === 'https://sahilo.example' ? next() : res.status(403).end();
  mountAccountProfile(app, { requireAuth, originCheck, store, owners: new Set() });
  app.use((_req, res) => res.status(404).end());
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options = {}) => fetch(base + path, { ...options, redirect: 'manual' });
  const headers = { 'X-Fixture-User': 'alice', Origin: 'https://sahilo.example' };
  return { dir, store, request, headers, cleanup: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); } };
}

test('gallery, catalog and image routes require authentication and self page avoids owner-only styles', async () => {
  const f = await fixture();
  try {
    for (const path of ['/account/avatars.json', '/account/pictures', '/account/avatar-image/pokemon-1', '/account-assets/avatar-picker.js'])
      assert.equal((await f.request(path)).status, 401);
    const catalog = await (await f.request('/account/avatars.json?category=games', { headers: f.headers })).json();
    assert.equal(catalog.items.length, 25);
    const pageResponse = await f.request('/account/pictures', { headers: f.headers });
    assert.match(pageResponse.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(pageResponse.headers.get('content-security-policy'), /form-action 'self'/);
    const page = await pageResponse.text();
    assert.match(page, /avatar-picker\.css/);
    assert.doesNotMatch(page, /\/atlas\/styles\.css/);
    assert.equal((page.match(/<form/g) || []).length, 1);
    const image = await f.request('/account/avatar-image/pokemon-1', { headers: f.headers });
    assert.equal(image.status, 200);
    assert.match(image.headers.get('content-type'), /image\/png/);
    assert.equal(Buffer.from(await image.arrayBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal((await f.request('/account/avatar-image/not-listed', { headers: f.headers })).status, 404);
    assert.equal((await f.request('/account/avatar-image/..%2F..%2Fusers.json', { headers: f.headers })).status, 404);
  } finally { await f.cleanup(); }
});

test('JSON and form saves accept only catalog entries and preserve account identity and other users', async () => {
  const f = await fixture();
  try {
    const json = body => f.request('/account/avatar', { method: 'POST', headers: { ...f.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await json({ avatar: 'pokemon-9999999' })).status, 400);
    assert.equal((await json({ avatar: 'pokemon-25' })).status, 200);
    const account = await f.store.get('alice');
    assert.equal(account.avatar, 'pokemon-25');
    assert.equal(account.profileMarker, 'identity-a');
    assert.equal(account.hash, 'unchanged');
    const form = (values, extraHeaders = {}) => f.request('/account/pictures', { method: 'POST', headers: { ...f.headers, 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders }, body: new URLSearchParams(values) });
    assert.equal((await form({ avatar: 'pokemon-1', revision: 'revision-a', previous: 'classic-0' })).status, 409);
    assert.equal((await form({ avatar: 'pokemon-1', revision: 'revision-a', previous: 'pokemon-25' }, { Origin: 'https://evil.test' })).status, 403);
    const saved = await form({ avatar: 'pokemon-1', revision: 'revision-a', previous: 'pokemon-25', username: 'bob' });
    assert.equal(saved.status, 303);
    assert.equal((await f.store.get('alice')).avatar, 'pokemon-1');
    assert.equal((await f.store.get('bob')).avatar, 'anime-0');
    await f.store.update('alice', current => ({ ...current, revision: 'changed-revision' }));
    assert.equal((await json({ avatar: 'pokemon-2' })).status, 409);
    assert.equal((await f.store.get('alice')).avatar, 'pokemon-1');
  } finally { await f.cleanup(); }
});

test('public avatars contain only original patterns and a synthetic credit has a strict URL', () => {
  assert.equal(avatarCatalog.length, 73);
  assert.equal(avatarCatalog.filter(item => item.sprite).length, 32);
  assert.ok(avatarCatalog.every(item => !item.credit));
  const sample = { ...getAvatar('anilist-1'), credit: {
    provider: 'TVmaze', sourceUrl: 'https://www.tvmaze.com/shows/1/test',
    metadataLicense: 'CC BY-SA 4.0', metadataLicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  } };
  assert.deepEqual(validateAvatarCatalog([sample])[0].credit, sample.credit);
  for (const sourceUrl of ['javascript:alert(1)', 'https://www.tvmaze.com.evil.test/shows/1/test', 'https://www.tvmaze.com/shows/1/test?redirect=evil'])
    assert.throws(() => validateAvatarCatalog([{ ...sample, credit: { ...sample.credit, sourceUrl } }]));
});

test('withdrawal removes choices and both image routes without changing stored accounts', async () => {
  const f = await fixture();
  try {
    const item = getAvatar('anilist-1');
    await f.store.update('alice', current => ({ ...current, avatar: item.id }));
    const before = await f.store.get('alice');
    const policy = join(f.dir, 'avatar-withdrawals.json');
    const json = avatar => f.request('/account/avatar', { method: 'POST', headers: { ...f.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar }) });
    const form = avatar => f.request('/account/pictures', { method: 'POST', headers: { ...f.headers, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ avatar, revision: 'revision-a', previous: item.id }) });
    const original = await f.request(item.image, { headers: f.headers });
    assert.equal(original.status, 200);
    assert.equal(original.headers.get('cache-control'), 'no-store');
    assert.match(original.headers.get('content-type'), /image\/png/);
    await writeFile(policy, JSON.stringify({ version: 1, withdrawn: [item.id] }), { mode: 0o600 });
    assert.equal(validAvatar(item.id), true, 'stored ID remains valid');
    const catalog = await (await f.request('/account/avatars.json?category=anime', { headers: { ...f.headers, 'X-Streamio-Avatar-Credits': 'tvmaze-v1' } })).json();
    assert.equal(catalog.total, 15);
    assert.equal(catalog.items.some(value => value.id === item.id), false);
    for (const path of ['/account/avatar-image/' + item.id, item.image]) {
      for (const method of ['GET', 'HEAD']) {
        const response = await f.request(path, { headers: f.headers, method });
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        if (method === 'GET') assert.match(await response.text(), /Picture unavailable/);
      }
    }
    for (const path of [item.image.replace('/portraits/', '/portraits//'), item.image.replace('/portraits/', '/portraits%2F'), '/account-assets/avatar-catalog.json'])
      assert.equal((await f.request(path, { headers: f.headers })).status, 404);
    assert.equal((await json(item.id)).status, 400);
    assert.equal((await form(item.id)).status, 400);
    assert.deepEqual(await f.store.get('alice'), before);
    assert.equal((await f.store.get('bob')).avatar, 'anime-0');
    await writeFile(policy, '{malformed');
    assert.equal((await f.request('/account/avatars.json', { headers: f.headers })).status, 503);
    assert.equal((await json('pokemon-1')).status, 400);
    assert.match((await f.request('/account/avatar-image/pokemon-1', { headers: f.headers })).headers.get('content-type'), /svg/);
    await unlink(policy);
    await symlink(join(f.dir, 'missing.json'), policy);
    assert.equal((await f.request('/account/avatars.json', { headers: f.headers })).status, 503);
    assert.deepEqual(await f.store.get('alice'), before);
    await unlink(policy);
    assert.equal((await json('pokemon-1')).status, 200);
  } finally { await f.cleanup(); }
});

test('both self selection routes recheck withdrawal inside the queued mutation', async () => {
  for (const route of ['/account/avatar', '/account/pictures']) {
    const f = await fixture();
    try {
      const update = f.store.update.bind(f.store);
      f.store.update = async (username, operation) => {
        await writeFile(join(f.dir, 'avatar-withdrawals.json'), JSON.stringify({ version: 1, withdrawn: ['pokemon-1'] }), { mode: 0o600 });
        return update(username, operation);
      };
      const isJson = route === '/account/avatar';
      const response = await f.request(route, { method: 'POST', headers: { ...f.headers, 'Content-Type': isJson ? 'application/json' : 'application/x-www-form-urlencoded' }, body: isJson ? JSON.stringify({ avatar: 'pokemon-1' }) : new URLSearchParams({ avatar: 'pokemon-1', revision: 'revision-a', previous: 'classic-0' }) });
      assert.equal(response.status, 400);
      assert.equal((await f.store.get('alice')).avatar, 'classic-0');
    } finally { await f.cleanup(); }
  }
});
