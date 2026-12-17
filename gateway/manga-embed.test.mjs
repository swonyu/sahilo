// Local synthetic HTTP and VM tests only. No live accounts or external provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import vm from 'node:vm';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';
const bridgeSource = await readFile(new URL('./manga/embed.js', import.meta.url), 'utf8');
const appSource = await readFile(new URL('./manga/app.js', import.meta.url), 'utf8');
const ORIGIN = 'https://manga-embed.test';
const PASSWORD = 'Synthetic-local-test-only-123';
const flush = () => new Promise(resolve => setImmediate(resolve));
async function gatewayFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'manga-embed-'));
  const usersFile = join(dir, 'users.json'), addonsFile = join(dir, 'addons.json');
  const store = new UserStore(usersFile);
  for (const username of ['viewer', 'second']) await store.update(username, async () => ({
    ...(await passwordHash(PASSWORD)), profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex'),
  }));
  await writeFile(addonsFile, '[]');
  const { server, settle } = createGateway({ publicOrigin: ORIGIN, privateOrigin: null,
    usersFile, addonsFile, directWeb: true, secureCookie: true, trustedConnectorIP: '', atlasUsers: [],
    recoveryMailer: { enabled: false }, readHost: async () => ({}),
    webTarget: 'http://127.0.0.1:1', serverTarget: 'http://127.0.0.1:1',
    mangaCatalog: { title: async id => ({ item: { id } }), titles: async ids => ({ items: ids.map(id => ({ id })) }) },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = (path, { method = 'GET', cookie, headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method,
      headers: { Host: 'manga-embed.test', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
  const login = async username => {
    const r = await request('/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password: PASSWORD }).toString() });
    assert.equal(r.status, 303);
    return r.headers['set-cookie'].find(v => v.startsWith('__Host-stremio_session=')).split(';')[0];
  };
  return { request, login, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await settle(); await rm(dir, { recursive: true, force: true }); } };
}
test('real gateway permits only the exact authenticated embed document and guards account changes', async () => {
  const f = await gatewayFixture();
  try {
    const anonymous = await f.request('/manga/?embed=1', { headers: { Accept: 'text/html' } });
    assert.equal(anonymous.status, 303); assert.equal(anonymous.headers.location, '/login');
    assert.equal(anonymous.headers['x-frame-options'], 'DENY');
    const forged = await f.request('/manga/api/session', { headers: { 'X-Streamio-Account': 'a'.repeat(64) } });
    assert.equal(forged.status, 401);
    const cookie = await f.login('viewer'), second = await f.login('second');
    const session = await f.request('/manga/api/session', { cookie });
    const accountId = JSON.parse(session.text).accountId;
    assert.match(accountId, /^[a-f0-9]{64}$/);
    assert.equal(session.headers['x-frame-options'], 'DENY');
    for (const suffix of ['pages/1', 'download']) {
      const native = await f.request('/manga/api/reader/books/book/' + suffix + '?account=' + accountId, { cookie: second });
      assert.equal(native.status, 409, 'native reader URL cannot cross accounts');
      assert.equal(JSON.parse(native.text).code, 'account_changed');
    }
    const embedded = await f.request('/manga/?embed=1', { cookie });
    assert.equal(embedded.status, 200); assert.equal(embedded.headers['x-frame-options'], 'SAMEORIGIN');
    assert.match(embedded.headers['content-security-policy'], /frame-ancestors 'self';/);
    assert.equal(embedded.headers['cache-control'], 'no-store');
    assert.match(embedded.text, /embed\.js[\s\S]*app\.js/);
    for (const path of ['/manga/', '/manga/?embed=0', '/manga/?embed=1&embed=1', '/manga/index.html?embed=1', '/manga/embed.js?embed=1', '/manga/api/session?embed=1']) {
      const r = await f.request(path, { cookie }); assert.equal(r.status, 200, path);
      assert.equal(r.headers['x-frame-options'], 'DENY', path); assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/, path);
    }
    const head = await f.request('/manga/?embed=1', { cookie, method: 'HEAD' }); assert.equal(head.headers['x-frame-options'], 'DENY');
    const login = await f.request('/login', { headers: { Accept: 'text/html' } });
    assert.equal(login.headers['x-frame-options'], 'DENY'); assert.match(login.headers['content-security-policy'], /frame-ancestors 'none'/);
    const post = (selected, expected, origin = ORIGIN) => f.request('/manga/api/library', { cookie: selected, method: 'POST', headers: {
      Origin: origin, 'Content-Type': 'application/json', ...(expected !== undefined ? { 'X-Streamio-Account': expected } : {}),
    }, body: JSON.stringify({ id: 'mu-1', action: 'add' }) });
    assert.equal((await post(cookie, accountId, 'https://other.test')).status, 403);
    const mismatch = await post(second, accountId); assert.equal(mismatch.status, 409); assert.equal(JSON.parse(mismatch.text).code, 'account_changed');
    assert.equal((await post(cookie, 'invalid')).status, 409);
    assert.equal((await post(cookie, '')).status, 409);
    assert.equal(JSON.parse((await f.request('/manga/api/library', { cookie: second })).text).total, 0);
    assert.equal((await post(cookie, accountId)).status, 200);
    assert.equal((await post(second, undefined)).status, 200, 'older clients remain supported');
  } finally { await f.close(); }
});
function bridgeFixture({ embedded = true, framed = true, hash = '#/files' } = {}) {
  const listeners = {}, docListeners = {}, sent = [], replaced = [], classes = new Set();
  const location = { origin: ORIGIN, pathname: '/manga/', search: embedded ? '?embed=1' : '', hash };
  const parent = { postMessage: (message, target) => sent.push({ message: JSON.parse(JSON.stringify(message)), target }) };
  const window = { location, parent, addEventListener: (name, fn) => { listeners[name] = fn; }, dispatchEvent: event => listeners[event.type]?.(event),
    history: { replaceState: (_state, _title, url) => { replaced.push(url); location.hash = new URL(url, ORIGIN).hash; } } };
  if (!framed) window.parent = window;
  const main = { setAttribute() {}, focus() { this.focused = true; }, scrollIntoView() {} };
  const document = { documentElement: { classList: { add: name => classes.add(name) } }, addEventListener: (name, fn) => { docListeners[name] = fn; }, getElementById: () => main };
  vm.runInNewContext(bridgeSource, { URL, URLSearchParams, Event, window, document }, { timeout: 1000 });
  const receive = (data, extra = {}) => listeners.message?.({ data, origin: ORIGIN, source: parent, ...extra });
  const click = (href, extra = {}, attributes = {}) => {
    const anchor = { target: '', getAttribute: () => href, hasAttribute: key => Object.hasOwn(attributes, key), ...attributes };
    const event = { button: 0, defaultPrevented: false, target: { closest: () => anchor }, preventDefault() { this.defaultPrevented = true; }, ...extra };
    docListeners.click?.(event); return event;
  };
  return { window, parent, listeners, sent, replaced, classes, main, receive, click };
}
const message = (type, fields = {}) => ({ channel: 'streamio:manga', version: 2, type, ...fields });
test('bridge opts in only for embedded framed documents and normalizes deep links', () => {
  for (const options of [{ embedded: false }, { framed: false }]) {
    const f = bridgeFixture(options); assert.equal(f.window.streamioMangaEmbed, undefined); assert.equal(f.sent.length, 0); assert.equal(f.replaced.length, 0);
  }
  const f = bridgeFixture({ hash: '#/search?q=Arabic title' });
  assert.equal(f.window.location.hash, '#/search?q=Arabic%20title'); assert.ok(f.classes.has('embedded'));
  assert.deepEqual(f.sent, [], 'script load is not initialized readiness');
  for (const hash of ['', '#//evil.test', '#/bad\\path', '#/bad\nroute', '#/' + 'x'.repeat(4096)]) assert.equal(bridgeFixture({ hash }).window.location.hash, '#/');
});
test('bridge validates exact message schema, origin and parent; connect retries do not create restore loops', () => {
  const f = bridgeFixture(); let changes = 0; f.listeners.hashchange = () => changes++;
  const restore = message('restore', { route: '/read/book?page=2' });
  for (const data of [null, [], { ...restore, version: 1 }, { ...restore, extra: true }, message('navigate', { route: '/files' }), message('restore', { route: '//evil.test' }), message('restore', { route: '/bad\\x' })]) f.receive(data);
  f.receive(restore, { origin: 'https://other.test' }); f.receive(restore, { source: {} });
  assert.equal(changes, 0); assert.equal(f.replaced.length, 0);
  f.receive(message('connect', { accountId: 'a'.repeat(64) })); assert.equal(f.sent.length, 0);
  f.window.streamioMangaEmbed.initialized('a'.repeat(64)); assert.equal(f.sent.length, 1);
  f.receive(message('connect', { accountId: 'a'.repeat(64) })); assert.equal(f.sent.length, 2);
  f.receive(restore); assert.equal(changes, 1); assert.equal(f.window.location.hash, '#/read/book?page=2'); assert.equal(f.sent.length, 2);
  f.receive(restore); assert.equal(changes, 2);
  f.receive(message('restore', { route: '/files' })); assert.equal(changes, 3); assert.equal(f.sent.length, 2);
});
test('embedded exports require a connected matching account and send only a local comic blob to the parent', () => {
  const f = bridgeFixture(), account = 'a'.repeat(64);
  const url = `blob:${ORIGIN}/12345678-1234-1234-1234-123456789abc`;
  assert.equal(f.window.streamioMangaEmbed.download(url, 'peppercarrot-e1.zip', account), false);
  f.window.streamioMangaEmbed.initialized(account);
  assert.equal(f.window.streamioMangaEmbed.download(url, 'peppercarrot-e1.zip', account), false);
  f.receive(message('connect', { accountId: account }));
  const count = f.sent.length;
  for (const [badUrl, name, owner] of [
    ['https://other.test/chapter.zip', 'chapter.zip', account],
    ['blob:https://other.test/12345678-1234-1234-1234-123456789abc', 'chapter.zip', account],
    [url + '/extra', 'chapter.zip', account], [url, '../chapter.zip', account],
    [url, 'chapter.html', account], [url, 'chapter.zip', 'b'.repeat(64)],
  ]) assert.equal(f.window.streamioMangaEmbed.download(badUrl, name, owner), false);
  assert.equal(f.sent.length, count);
  assert.equal(f.window.streamioMangaEmbed.download(url, 'peppercarrot-e1.zip', account), true);
  assert.deepEqual(f.sent.at(-1), { message: message('download', { url, filename: 'peppercarrot-e1.zip', accountId: account }), target: ORIGIN });
  assert.equal(f.window.streamioMangaEmbed.download(url, 'Chapter 1.cbz', account), true);
});
test('embedded unmodified hash links ask parent once; shell commands are fixed and existing download links stay native', () => {
  const f = bridgeFixture();
  assert.equal(f.click('#/library').defaultPrevented, true); assert.deepEqual(f.sent.at(-1).message, message('navigate', { route: '/library' }));
  assert.equal(f.replaced.length, 0); assert.equal(f.window.location.hash, '#/files');
  const count = f.sent.length;
  for (const extras of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) assert.equal(f.click('#/library', extras).defaultPrevented, false);
  assert.equal(f.click('/manga/api/reader/books/book/download', {}, { download: '' }).defaultPrevented, false);
  assert.equal(f.click('https://publisher.example', {}, { target: '_blank' }).defaultPrevented, false); assert.equal(f.sent.length, count);
  assert.equal(f.click('/').defaultPrevented, true); assert.equal(f.sent.at(-1).message.type, 'home');
  assert.equal(f.click('/account').defaultPrevented, true); assert.equal(f.sent.at(-1).message.type, 'account');
  f.window.streamioMangaEmbed.command('https://other.test'); assert.equal(f.sent.at(-1).message.type, 'account');
  f.window.streamioMangaEmbed.navigate('/search?q=two words'); assert.equal(f.sent.at(-1).message.route, '/search?q=two%20words');
  f.window.streamioMangaEmbed.replace('/read/book?page=3'); assert.deepEqual(f.sent.at(-1).message, message('replace', { route: '/read/book?page=3' }));
  const replacedCount = f.sent.length;
  for (const invalid of ['//evil.test', '/bad\\path', '/bad\nroute', '/' + 'م'.repeat(1000)]) f.window.streamioMangaEmbed.replace(invalid);
  assert.equal(f.sent.length, replacedCount); assert.equal(f.replaced.length, 0);
  assert.equal(f.click('#main').defaultPrevented, true); assert.equal(f.main.focused, true);
});
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.value = ''; this.style = {}; this.dataset = {}; this.attrs = {}; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  set textContent(value) { this.children = [String(value)]; }
  get textContent() { return this.children.map(v => typeof v === 'string' ? v : v.textContent).join(''); }
  get options() { return this.children; }
  setAttribute(key, value) { this.attrs[key] = value; if (key === 'value') this.value = value; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  dispatch(name) { for (const fn of this.listeners[name] || []) fn({ preventDefault() {} }); }
  focus() {} scrollIntoView() {} remove() {}
}
async function appFixture(embedded, hash = '#/') {
  const nodes = Object.fromEntries(['view','status','search-form','q','genre','card','source','sort','kind','publication-status','default-source','save-defaults','reset-defaults','preferences-status','source-info'].map(id => [id,new Element(id)]));
  const requests = [], commands = [], ready = [], replacements = [], assignments = [], listeners = {};
  const window = { setInterval: () => 0, clearInterval() {}, location: { hash, assign: value => assignments.push(value) }, addEventListener: (name, fn) => { listeners[name] = fn; }, ...(embedded ? { streamioMangaEmbed: { initialized: id => { ready.push(id); return true; }, command: type => commands.push(type), navigate() {}, replace: route => replacements.push(route) } } : {}) };
  const document = { getElementById: id => nodes[id], createElement: tag => new Element(tag), querySelectorAll: () => [] };
  const context = vm.createContext({ window, document, AbortController, URLSearchParams, fetch: (url, options) => new Promise(resolve => requests.push({ url, options, answer(body, status = 200) { resolve({ status, ok: status < 400, json: async () => body }); } })) });
  vm.runInContext(appSource, context, { timeout: 1000 });
  return { nodes, requests, commands, ready, replacements, assignments, restore(route) { window.location.hash='#'+route; listeners.hashchange(); } };
}
test('app binds subsequent API calls to session account and blocks all retries after account mismatch', async () => {
  const f = await appFixture(true), accountId = 'a'.repeat(64);
  f.requests[0].answer({ accountId, providers: [] }); await flush();
  assert.equal(f.requests[1].options.headers['X-Streamio-Account'], accountId);
  f.requests[1].answer({ code: 'account_changed' }, 409); await flush();
  assert.deepEqual(f.commands, ['account-changed']); assert.equal(f.assignments.length, 0);
  const count = f.requests.length; f.nodes['search-form'].dispatch('submit'); f.nodes['reset-defaults'].dispatch('click'); await flush();
  assert.equal(f.requests.length, count); assert.equal(f.nodes.view.children.length, 0);
});
test('embedded expired/missing identity signals parent; standalone expired login redirect remains', async () => {
  for (const embedded of [true,false]) {
    const f = await appFixture(embedded); f.requests[0].answer({},401); await flush();
    assert.deepEqual(f.commands, embedded ? ['auth-required'] : []); assert.deepEqual(f.assignments, embedded ? [] : ['/login']);
    f.nodes['search-form'].dispatch('submit'); await flush(); assert.equal(f.requests.length,1);
  }
  const missing = await appFixture(true); missing.requests[0].answer({ providers: [] }); await flush();
  assert.deepEqual(missing.commands,['account-changed']); assert.equal(missing.requests.length,1);
});

test('embedded resume canonicalizes its resolved page once; explicit Back page remains authoritative', async () => {
  for (const [hash, expected, shownPage] of [['#/read/book', ['/read/book?page=2&series=series&restore=1'], 2], ['#/read/book?page=1&series=series', [], 1]]) {
    const f = await appFixture(true, hash);
    f.requests[0].answer({ accountId: 'a'.repeat(64), providers: [] }); await flush();
    f.requests[1].answer({ defaultSource: '', sources: {} }); await flush();
    const metadata = f.requests.find(r => r.url === '/manga/api/reader/books/book');
    assert.ok(metadata, 'reader metadata request');
    metadata.answer({ id: 'book', title: 'Example', seriesId: 'series', page: 2, pageCount: 3, completed: false, direction: 'ltr' }); await flush();
    assert.deepEqual(f.replacements, expected);
    if (expected.length) {
      assert.match(f.nodes.view.textContent,/Loading/,'wait for canonical shell route before rendering a transient reader');
      f.restore(expected[0]); await flush();
      f.requests.filter(r=>r.url==='/manga/api/reader/books/book').at(-1).answer({id:'book',title:'Example',seriesId:'series',page:2,pageCount:3,completed:false,direction:'ltr'}); await flush();
    }
    assert.match(f.nodes.status.textContent, new RegExp(`Page ${shownPage} of 3`));
  }
});

 test('ready waits for authenticated initialization and carries matching account identity', async () => {
  const f = bridgeFixture();
  f.receive(message('connect', { accountId: 'a'.repeat(64) }));
  f.receive(message('restore', { route: '/private' }));
  assert.equal(f.sent.length, 0); assert.equal(f.replaced.length, 0);
  assert.equal(f.window.streamioMangaEmbed.initialized('b'.repeat(64)), false);
  assert.equal(f.sent.at(-1).message.type, 'account-changed');
  f.receive(message('restore', { route: '/private' })); assert.equal(f.replaced.length, 0);
  const app = await appFixture(true);
  app.requests[0].answer({ accountId: 'a'.repeat(64), providers: [] }); await flush();
  assert.deepEqual(app.ready, []);
  app.requests[1].answer({ defaultSource: '', sources: {} }); await flush();
  assert.deepEqual(app.ready, ['a'.repeat(64)]);
});
