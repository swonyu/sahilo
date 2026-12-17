import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from './server.mjs';

const ORIGIN = 'https://streamio.fixture.invalid';
const BRAND = '/branding/sahlio-opaque-20261117-c651a744';
const ICONS = [
  ...[16, 32, 48, 64, 128, 180, 192, 256, 512, 1024].map(size => BRAND + '/icon-' + size + '.png'),
  BRAND + '/apple-touch-icon.png', BRAND + '/maskable-1024.png', BRAND + '/favicon.ico',
];
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const ICO = Buffer.from('000001000100', 'hex');
const MANIFEST = JSON.stringify({ name: 'Sahilo', start_url: './', scope: './', icons: [] });
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'streamio-public-branding-'));
  await writeFile(join(directory, 'users.json'), '{}');
  await writeFile(join(directory, 'site-addons.json'), '[]');
  const requests = [];
  let override = null;
  const upstream = http.createServer((req, res) => {
    requests.push({ url: req.url, method: req.method, headers: req.headers });
    const response = override || (req.url === '/manifest.json'
      ? { type: 'application/json; charset=utf-8', body: MANIFEST }
      : ICONS.includes(req.url)
        ? { type: req.url.endsWith('.ico') ? 'image/vnd.microsoft.icon' : 'image/png', body: req.url.endsWith('.ico') ? ICO : PNG }
        : { type: 'text/html', body: 'SYNTHETIC PRIVATE APP MUST NOT BE EXPOSED' });
    res.writeHead(response.status || 200, {
      'Content-Type': response.type,
      'Set-Cookie': 'upstream=must-not-be-forwarded; Path=/',
      ...(response.headers || {}),
    });
    res.end(req.method === 'HEAD' ? undefined : response.body);
  });
  const upstreamPort = await listen(upstream);
  const gateway = createGateway({
    publicOrigin: ORIGIN, privateOrigin: 'https://private.fixture.invalid', directWeb: true,
    usersFile: join(directory, 'users.json'), addonsFile: join(directory, 'site-addons.json'),
    webTarget: 'http://127.0.0.1:' + upstreamPort, allowStreaming: false,
    privateMangaConfigFile: '', suwayomiMangaConfigFile: '', privateAddonTransport: false,
    recoveryMailer: { enabled: false, send: async () => {} },
  });
  const port = await listen(gateway.server);
  const request = (route, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: route, method,
      headers: { Host: new URL(ORIGIN).host, Accept: 'application/json', Connection: 'close', ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  return {
    request, requests, override: response => { override = response; },
    async cleanup() {
      await close(gateway.server);
      await close(upstream);
      await gateway.settle();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('anonymous installs can fetch the exact manifest and every chosen branding asset using GET and HEAD', async () => {
  const f = await fixture();
  try {
    const manifest = await f.request('/manifest.json');
    assert.equal(manifest.status, 200);
    assert.equal(JSON.parse(manifest.body).name, 'Sahilo');
    assert.match(manifest.headers['content-type'], /^application\/manifest\+json/);
    assert.equal(manifest.headers['cache-control'], 'no-store');
    assert.equal(manifest.headers['set-cookie'], undefined);
    for (const path of ICONS) {
      const icon = await f.request(path);
      assert.equal(icon.status, 200, path);
      assert.equal(icon.headers['set-cookie'], undefined);
      assert.equal(icon.headers['x-content-type-options'], 'nosniff');
      assert.match(icon.headers['cache-control'], /immutable/);
      assert.deepEqual(icon.body, path.endsWith('.ico') ? ICO : PNG);
      const head = await f.request(path, { method: 'HEAD' });
      assert.equal(head.status, 200, path + ' HEAD');
      assert.equal(head.body.length, 0);
    }
    const manifestHead = await f.request('/manifest.json', { method: 'HEAD' });
    assert.equal(manifestHead.status, 200);
    assert.equal(manifestHead.body.length, 0);
  } finally { await f.cleanup(); }
});

test('public branding never forwards authentication or visitor identity headers to the static upstream', async () => {
  const f = await fixture();
  try {
    const result = await f.request(BRAND + '/icon-192.png', { headers: {
      Cookie: 'synthetic=private', Authorization: 'Bearer synthetic-private',
      Forwarded: 'host=other.invalid', 'X-Forwarded-Host': 'other.invalid',
      'X-Authenticated-User': 'synthetic-user', 'CF-Connecting-IP': '192.0.2.9',
    } });
    assert.equal(result.status, 200);
    assert.equal(f.requests.length, 1);
    for (const header of ['cookie', 'authorization', 'forwarded', 'x-forwarded-host', 'x-authenticated-user', 'cf-connecting-ip'])
      assert.equal(f.requests[0].headers[header], undefined, header);
  } finally { await f.cleanup(); }
});

test('brand access keeps exact Host and Origin boundaries and rejects mutation methods', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.request('/manifest.json', { headers: { Host: 'other.invalid' } })).status, 421);
    assert.equal((await f.request('/manifest.json', { headers: { Origin: 'https://other.invalid' } })).status, 403);
    assert.equal((await f.request('/manifest.json', { headers: { Origin: ORIGIN } })).status, 200);
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const result = await f.request('/manifest.json', { method, headers: { Origin: ORIGIN } });
      assert.equal(result.status, 405, method);
      assert.equal(result.headers.allow, 'GET, HEAD');
    }
    assert.equal(f.requests.length, 1, 'rejected requests do not contact the static upstream');
  } finally { await f.cleanup(); }
});

test('unknown, encoded, traversal and query routes cannot broaden anonymous access', async () => {
  const f = await fixture();
  try {
    for (const route of [
      '/site-config.json', '/account/library', '/account/profile.json', '/server/settings',
      '/manifest.json?next=/account/library', '/manifest.json/', '/%6danifest.json',
      BRAND + '/unknown.png', BRAND + '/icon-2048.png', BRAND + '/icon-192.png/private',
      BRAND + '/%69con-192.png', BRAND + '/../icon-192.png', BRAND + '/%2e%2e/icon-192.png',
      '/branding/../site-config.json', '/branding/%2e%2e/site-config.json',
      '/images/icon_196x196.png', '/app/scripts/private.js',
    ]) {
      const result = await f.request(route);
      assert.ok([400, 401, 403, 404].includes(result.status), route + ': ' + result.status);
      assert.doesNotMatch(result.body.toString(), /SYNTHETIC PRIVATE APP/);
    }
    assert.equal(f.requests.length, 0);
  } finally { await f.cleanup(); }
});

test('anonymous metadata rejects upstream HTML fallbacks, redirects, malformed JSON and oversized bodies', async () => {
  const f = await fixture();
  try {
    for (const response of [
      { type: 'text/html', body: 'SYNTHETIC PRIVATE APP MUST NOT BE EXPOSED' },
      { type: 'application/json', body: '{not-json' },
      { type: 'application/json', body: '{}', status: 302, headers: { Location: '/account/library' } },
      { type: 'application/json', body: JSON.stringify({ value: 'x'.repeat(70 * 1024) }) },
    ]) {
      f.override(response);
      const result = await f.request('/manifest.json');
      assert.equal(result.status, 502);
      assert.doesNotMatch(result.body.toString(), /SYNTHETIC PRIVATE APP|not-json|xx/);
      assert.equal(result.headers['cache-control'], 'no-store');
      assert.equal(result.headers['set-cookie'], undefined);
    }
    for (const response of [
      { type: 'text/html', body: 'SYNTHETIC PRIVATE APP MUST NOT BE EXPOSED' },
      { type: 'image/png', body: Buffer.alloc(4 * 1024 * 1024 + 1, 1) },
      { type: 'image/png', body: 'not-an-image' },
    ]) {
      f.override(response);
      const result = await f.request(BRAND + '/icon-192.png');
      assert.equal(result.status, 502);
      assert.equal(result.headers['set-cookie'], undefined);
    }
  } finally { await f.cleanup(); }
});

test('signed-out account pages advertise the same installed app identity', async () => {
  const f = await fixture();
  try {
    for (const path of ['/login', '/signup', '/forgot-password']) {
      const result = await f.request(path, { headers: { Accept: 'text/html' } });
      assert.equal(result.status, 200);
      const html = result.body.toString();
      assert.match(html, /<title>[^<]+ · Sahilo<\/title>/);
      assert.ok(html.includes('rel="manifest" href="/manifest.json"'));
      assert.ok(html.includes('href="' + BRAND + '/apple-touch-icon.png"'));
      assert.ok(html.includes('href="' + BRAND + '/favicon.ico"'));
      assert.match(html, /name="apple-mobile-web-app-title" content="Sahilo"/);
    }
  } finally { await f.cleanup(); }
});
