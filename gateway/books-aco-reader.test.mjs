import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import express from 'express';
import { createAcoReader, lookupAcoAddress, mountAcoReader } from './integrations/books-aco-reader.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/books-aco/synthetic-manifest.json', import.meta.url), 'utf8')).manifest;
const base = 'https://sites.dlib.nyu.edu/viewer';
const first = 'aco-fixture_aco000001';
const book = id => ({ id, sourceUrl: `${base}/books/${id.slice(4)}/1` });
const fixtureFor = id => JSON.parse(JSON.stringify(fixture).replaceAll('fixture_aco000001', id.slice(4)));
const options = { accountId: 'account-a' };
const asError = (status, message) => ({ status, message });
const getBook = id => /^aco-fixture_aco00000[1-6]$/.test(id) ? book(id) : undefined;
const turn = () => new Promise(resolve => setImmediate(resolve));

function response(body, { statusCode = 200, headers = {}, ...overrides } = {}) {
  const chunks = Array.isArray(body) ? body : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  return Object.assign(Readable.from(chunks), {
    statusCode, headers: { 'content-type': 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"', ...headers }, ...overrides,
  });
}

function assertUrl(url, id = first) {
  assert.equal(url.href, `${base}/api/presentation/books/${id.slice(4)}/manifest.json`);
}

test('accepts and freezes only normalized source data for an exact known edition', async () => {
  const supplied = fixtureFor(first);
  supplied.label.ar = ['<b>كتاب اختباري</b>'];
  supplied.metadata[0].value.ar = ['<a href="https://example.test">مؤلف اختباري</a>'];
  supplied.rendering = [{ id: 'https://example.test/private.pdf', type: 'Text' }];
  const reader = createAcoReader({ getBook, transport: async (url, init) => {
    assertUrl(url);
    assert.deepEqual(Object.keys(init), ['signal']);
    return response(supplied);
  } });
  const data = await reader.getManifest(first, options);
  assert.deepEqual(Object.keys(data), [
    'id', 'editionVersion', 'title', 'authors', 'language', 'pageCount', 'direction', 'pages',
    'rightsNote', 'sourceUrl', 'downloadUrl',
  ]);
  assert.equal(data.id, first);
  assert.equal(data.sourceUrl, book(first).sourceUrl);
  assert.match(data.editionVersion, /^[0-9a-f]{64}$/);
  assert.equal(data.title, 'كتاب اختباري');
  assert.deepEqual(data.authors, ['مؤلف اختباري']);
  assert.equal(data.language, 'Arabic');
  assert.equal(data.pageCount, 2);
  assert.equal(data.direction, 'rtl');
  assert.deepEqual(data.pages[1], { url: `${base}/api/image/books/fixture_aco000001/2/full/!1600,1600/0/default.jpg`, width: 2404, height: 3330, label: '2' });
  assert.match(data.rightsNote, /^NYU believes/);
  assert.equal(data.downloadUrl, null);
  assert.equal(Object.isFrozen(data.pages[0]), true);
  const changed = fixtureFor(first);
  changed.items.reverse();
  const moved = await createAcoReader({ getBook, transport: async () => response(changed) }).getManifest(first, options);
  assert.notEqual(moved.editionVersion, data.editionVersion);
});

test('unknown paired-zero geometry opens without fabricating dimensions or changing known editions', async () => {
  const known = await createAcoReader({ getBook, transport: async () => response(fixtureFor(first)) }).getManifest(first, options);
  // Captured from the unchanged positive-dimension contract at ce279d9.
  assert.equal(known.editionVersion, 'c17023fc24f66f562e2746a379eb4704a655be6d2e7e04d05cc1e57b13e07374');
  assert.equal(createHash('sha256').update(JSON.stringify(known)).digest('hex'), '65b3a68103486a0e7ea405fb553359ebb2eaa9fe1a7c400139a8a1dd23fefc71');
  const supplied = fixtureFor(first);
  for (const canvas of supplied.items) {
    canvas.width = canvas.height = 0;
    canvas.items[0].items[0].body.width = canvas.items[0].items[0].body.height = 0;
  }
  // Exact source shape observed in all1,236 pages of uaena_aco000001.
  const unknown = await createAcoReader({ getBook, transport: async () => response(supplied) }).getManifest(first, options);
  assert.equal(unknown.pageCount, known.pageCount);
  assert.deepEqual(unknown.pages, known.pages.map(page => ({ ...page, width: 0, height: 0 })));
  assert.notEqual(unknown.editionVersion, known.editionVersion);
  assert.equal(unknown.rightsNote, known.rightsNote);
});

test('unknown geometry rejects partial, fabricated and invalid dimension pairs and retains source guards', async t => {
  for (const [width, height] of [[0, 1], [1, 0], [-1, 0], [0, -1], [0.5, 0], [0, 0.5], [50001, 1], [1, 50001], [null, 0]]) {
    await t.test(`canvas ${width}/${height}`, async () => {
      const supplied = fixtureFor(first); Object.assign(supplied.items[0], { width, height });
      await assert.rejects(createAcoReader({ getBook, transport: async () => response(supplied) }).getManifest(first, options), asError(502, 'aco_invalid_manifest'));
    });
  }
  for (const [width, height] of [[0, 1], [1, 0], [-1, 0], [0, -1], [0.5, 0], [undefined, 0]]) {
    await t.test(`body ${width}/${height}`, async () => {
      const supplied = fixtureFor(first); supplied.items[0].width = supplied.items[0].height = 0;
      Object.assign(supplied.items[0].items[0].items[0].body, { width, height });
      await assert.rejects(createAcoReader({ getBook, transport: async () => response(supplied) }).getManifest(first, options), asError(502, 'aco_invalid_manifest'));
    });
  }
  for (const mutate of [m => delete m.requiredStatement, m => m.items[0].items[0].items[0].body.service[0].id = 'https://outside.invalid/image']) {
    const supplied = fixtureFor(first); supplied.items[0].width = supplied.items[0].height = 0;
    supplied.items[0].items[0].items[0].body.width = supplied.items[0].items[0].items[0].body.height = 0;
    mutate(supplied);
    await assert.rejects(createAcoReader({ getBook, transport: async () => response(supplied) }).getManifest(first, options), asError(502, 'aco_invalid_manifest'));
  }
});

test('rejects invalid rights, editions and painting paths before exposing page URLs', async t => {
  const failures = {
    'different manifest ID': m => m.id = m.id.replace('000001', '000002'),
    'foreign collection': m => m.partOf[0].id = m.partOf[0].id.replace('sites.dlib.nyu.edu', 'example.test'),
    'unrelated provider': m => m.provider[0].id = 'https://example.test/',
    'missing rights': m => delete m.requiredStatement,
    'negative rights assertion': m => m.requiredStatement.value.en = ['NYU believes the materials are not public domain.'],
    'conflicting rights URL': m => m.rights = 'https://rightsstatements.org/vocab/InC/1.0/',
    'foreign service': m => {
      const image = m.items[0].items[0].items[0].body;
      image.id = image.service[0].id = image.id.replace('sites.dlib.nyu.edu', 'sites.dlib.nyu.edu.example.test');
    },
    'cross-edition service': m => {
      const image = m.items[0].items[0].items[0].body;
      image.id = image.service[0].id = image.id.replace('000001', '000002');
    },
    'service query or redirector': m => {
      const image = m.items[0].items[0].items[0].body;
      image.id = image.service[0].id += '?url=https://example.test/';
    },
    'foreign body ID': m => m.items[0].items[0].items[0].body.id = 'https://example.test/secret',
    'duplicate painting root': m => {
      const firstImage = m.items[0].items[0].items[0].body;
      const secondImage = m.items[1].items[0].items[0].body;
      secondImage.id = secondImage.service[0].id = firstImage.id;
    },
    'missing canvas label': m => delete m.items[0].label,
    'invalid dimensions': m => m.items[0].width = 50_001,
    'too many pages': m => m.items = Array(4001).fill(m.items[0]),
    'oversize normalized output': m => {
      m.items = Array.from({ length: 3999 }, (_, index) => {
        const page = JSON.parse(JSON.stringify(m.items[0]).replaceAll('/1"', `/${index + 1}"`));
        page.label.en = ['م'.repeat(120)];
        return page;
      });
    },
  };
  for (const [name, mutate] of Object.entries(failures)) {
    await t.test(name, async () => {
      const supplied = fixtureFor(first);
      mutate(supplied);
      const reader = createAcoReader({ getBook, transport: async () => response(supplied) });
      await assert.rejects(reader.getManifest(first, options), asError(502, 'aco_invalid_manifest'));
    });
  }
});

test('rejects redirects, unsupported MIME, malformed JSON, truncation and excess stream bytes', async t => {
  const cases = {
    'redirect': () => response('', { statusCode: 302, headers: { location: 'https://127.0.0.1/manifest.json' } }),
    'HTML MIME': () => response(fixture, { headers: { 'content-type': 'text/html' } }),
    'HTML under JSON MIME': () => response('<html>challenge</html>'),
    'invalid UTF-8': () => response([Buffer.from([0xc3, 0x28])]),
    'declared oversized body': () => response('', { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }),
    'actual oversized body': () => response(Array(9).fill(Buffer.alloc(1024 * 1024))),
    'unexpected encoding': () => response(fixture, { headers: { 'content-encoding': 'gzip' } }),
    'truncated response': () => response(fixture, { headers: { 'content-length': String(Buffer.byteLength(JSON.stringify(fixture)) + 1) } }),
  };
  for (const [name, makeResponse] of Object.entries(cases)) {
    await t.test(name, async () => {
      let calls = 0;
      const incoming = makeResponse();
      const reader = createAcoReader({ getBook, transport: async url => {
        assertUrl(url);
        calls++;
        return incoming;
      } });
      await assert.rejects(reader.getManifest(first, options), asError(502, 'aco_invalid_manifest'));
      assert.equal(calls, 1);
      assert.equal(incoming.destroyed, true);
    });
  }
});

test('pins a public IPv4 resolution and rejects private, mixed, IPv6 and foreign hosts', async () => {
  const run = (addresses, { all = false, host = 'sites.dlib.nyu.edu' } = {}) =>
    new Promise((resolve, reject) => lookupAcoAddress(host, { all }, (error, ...args) => error ? reject(error) : resolve(args),
      (hostname, lookupOptions, callback) => {
        assert.equal(hostname, 'sites.dlib.nyu.edu');
        assert.deepEqual(lookupOptions, { all: true, family: 4 });
        callback(null, addresses.map(address => ({ address })));
      }));
  assert.deepEqual(await run(['8.8.8.8']), ['8.8.8.8', 4]);
  assert.deepEqual(await run(['8.8.8.8', '1.1.1.1'], { all: true }), [[{ address: '8.8.8.8', family: 4 }]]);
  for (const addresses of [[], ['::1'], ['8.8.8.8', '192.168.1.1'], ['127.0.0.1'], ['169.254.169.254'], ['100.64.0.1']]) {
    await assert.rejects(run(addresses), /aco_provider_address_rejected/);
  }
  await assert.rejects(run(['8.8.8.8'], { host: 'example.test' }), /aco_provider_address_rejected/);
});

test('uses one upstream slot, coalesces matching IDs, and bounds cache lifetime and size', async () => {
  let stamp = 1000;
  const calls = [];
  let release;
  const reader = createAcoReader({ getBook, now: () => stamp, transport: async url => {
    const id = 'aco-' + url.pathname.split('/').at(-2);
    calls.push(id);
    if (calls.length === 1) await new Promise(resolve => { release = resolve; });
    return response(fixtureFor(id));
  } });
  const initial = reader.getManifest(first, options);
  const joined = reader.getManifest(first, { accountId: 'account-b' });
  await assert.rejects(reader.getManifest('aco-fixture_aco000002', options), asError(429, 'aco_busy'));
  assert.deepEqual(calls, [first]);
  release();
  assert.equal(await joined, await initial);
  await assert.rejects(reader.getManifest('aco-fixture_aco000002', options), asError(429, 'aco_busy'));
  assert.equal((await reader.getManifest(first, options)).id, first);
  for (let n = 2; n <= 5; n++) {
    stamp += 1000;
    await reader.getManifest(`aco-fixture_aco00000${n}`, options);
  }
  stamp += 1000;
  await reader.getManifest(first, options);
  assert.equal(calls.filter(id => id === first).length, 2);
  stamp += 5 * 60_000;
  await reader.getManifest(first, options);
  assert.equal(calls.filter(id => id === first).length, 3);
});

test('honors a provider cooldown across accounts and serves warm editions', async () => {
  let stamp = Date.parse('2026-11-13T00:00:00Z');
  const statuses = [200, 429, 503, 200];
  const reader = createAcoReader({ getBook, now: () => stamp, transport: async url => {
    const statusCode = statuses.shift();
    if (statusCode !== 200) return response('', { statusCode, headers: {
      'retry-after': statusCode === 429 ? '5' : new Date(stamp + 8000).toUTCString(),
    } });
    return response(fixtureFor('aco-' + url.pathname.split('/').at(-2)));
  } });
  const other = 'aco-fixture_aco000002';
  await reader.getManifest(first, options);
  stamp += 1000;
  await assert.rejects(reader.getManifest(other, options), { ...asError(503, 'aco_provider_busy'), retryAfterMs: 5000 });
  assert.equal((await reader.getManifest(first, options)).id, first);
  stamp += 4999;
  await assert.rejects(reader.getManifest(other, { accountId: 'account-b' }), { ...asError(503, 'aco_provider_busy'), retryAfterMs: 1 });
  stamp += 1;
  await assert.rejects(reader.getManifest(other, options), { ...asError(503, 'aco_provider_busy'), retryAfterMs: 8000 });
  stamp += 8000;
  assert.equal((await reader.getManifest(other, options)).id, other);
  assert.deepEqual(statuses, []);
});

test('client cancellation preserves another waiter and cleans an abandoned upstream request', async () => {
  let stamp = 1000;
  const calls = [];
  let release;
  const reader = createAcoReader({ getBook, now: () => stamp, transport: (url, { signal }) => {
    const id = 'aco-' + url.pathname.split('/').at(-2);
    calls.push({ id, signal });
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      release = () => resolve(response(fixtureFor(id)));
    });
  } });
  const departing = new AbortController();
  const a = reader.getManifest(first, { ...options, signal: departing.signal });
  const b = reader.getManifest(first, { accountId: 'account-b' });
  await turn();
  departing.abort();
  await assert.rejects(a, asError(499, 'aco_cancelled'));
  assert.equal(calls[0].signal.aborted, false);
  release();
  assert.equal((await b).id, first);

  stamp += 1000;
  const other = 'aco-fixture_aco000002';
  const abandon = new AbortController();
  const c = reader.getManifest(other, { ...options, signal: abandon.signal });
  await turn();
  abandon.abort();
  await assert.rejects(c, asError(499, 'aco_cancelled'));
  assert.equal(calls[1].signal.aborted, true);
  await turn();
  stamp += 1000;
  const d = reader.getManifest(other, { accountId: 'account-b' });
  await turn();
  release();
  assert.equal((await d).id, other);
});

test('times out a hung upstream and destroys its late response before a later request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stamp = 1000;
  let upstreamSignal;
  let release;
  const late = response(fixture);
  const reader = createAcoReader({ getBook, now: () => stamp, transport: async (url, { signal }) => {
    if (url.href.includes('000001')) {
      upstreamSignal = signal;
      return new Promise(resolve => { release = resolve; });
    }
    return response(fixtureFor('aco-fixture_aco000002'));
  } });
  const pending = reader.getManifest(first, options);
  await turn();
  t.mock.timers.tick(14_999);
  assert.equal(upstreamSignal.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(pending, asError(504, 'aco_timeout'));
  assert.equal(upstreamSignal.aborted, true);
  stamp += 15_000;
  release(late);
  await turn();
  assert.equal(late.destroyed, true);
  assert.equal((await reader.getManifest('aco-fixture_aco000002', options)).pageCount, 2);
});

test('skips reader work when a connection closes before or during listener registration', async t => {
  let handler;
  mountAcoReader({ get: (_path, callback) => { handler = callback; } }, {
    reader: { getManifest() { assert.fail('disconnected request started reader work'); } },
    logger: { info() {} },
  });

  const disconnects = {
    'request already aborted': req => { req.aborted = true; },
    'response already destroyed': (_req, res) => { res.destroyed = true; },
    'response destroyed while attaching its listener': (_req, res) => {
      res.once = (event, callback) => {
        res.destroyed = true;
        return EventEmitter.prototype.once.call(res, event, callback);
      };
    },
  };
  for (const [name, disconnect] of Object.entries(disconnects)) {
    await t.test(name, async () => {
      const req = Object.assign(new EventEmitter(), {
        auth: { accountId: 'account-a' }, method: 'GET', params: { id: first }, originalUrl: '/books/api/aco/manifest',
      });
      const res = new EventEmitter();
      res.set = () => assert.fail('disconnected response attempted to set headers');
      disconnect(req, res);
      await handler(req, res);
      assert.equal(req.listenerCount('aborted'), 0);
      assert.equal(res.listenerCount('close'), 0);
    });
  }
});

test('authenticated route rejects bad IDs, catalogue source mismatches and every query without outbound traffic', async t => {
  const logs = [];
  let transports = 0;
  let lookups = 0;
  const reader = createAcoReader({
    getBook(id) {
      lookups++;
      if (id === 'aco-fixture_aco000006') return { ...book(id), sourceUrl: 'https://example.test/book' };
      return getBook(id);
    },
    transport: async url => { transports++; assertUrl(url); return response(fixture); },
  });
  const app = express();
  app.use('/books/api', (req, res, next) => {
    const identity = req.get('X-Test-Account');
    if (!identity) return res.sendStatus(401);
    if (identity !== 'invalid') req.auth = { accountId: identity };
    next();
  });
  mountAcoReader(app, { reader, logger: { info: line => logs.push(JSON.parse(line)) } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const route = id => `http://127.0.0.1:${server.address().port}/books/api/aco/${id}/manifest`;
  const alice = { headers: { 'X-Test-Account': 'account-a' } };
  assert.equal((await fetch(route(first))).status, 401);
  assert.equal((await fetch(route(first), { headers: { 'X-Test-Account': 'invalid' } })).status, 403);
  assert.equal((await fetch(route('unknown'), alice)).status, 404);
  assert.equal((await fetch(route('aco-fixture_aco000009'), alice)).status, 404);
  assert.equal((await fetch(route('aco-fixture_aco000006'), alice)).status, 404);
  assert.equal((await fetch(route(first) + '?url=http://127.0.0.1/', alice)).status, 404);
  const emptyQueryStatus = await new Promise((resolve, reject) => {
    const url = new URL(route(first));
    const client = request(url, { path: url.pathname + '?', headers: alice.headers }, incoming => {
      incoming.resume();
      resolve(incoming.statusCode);
    });
    client.once('error', reject);
    client.end();
  });
  assert.equal(emptyQueryStatus, 404);
  assert.equal((await fetch(route(first), { ...alice, method: 'HEAD' })).status, 405);
  assert.equal(lookups, 2);
  assert.equal(transports, 0);

  for (let i = 0; i < 12; i++) {
    const result = await fetch(route(first), alice);
    assert.equal(result.status, 200);
    assert.match(result.headers.get('cache-control'), /private, no-store/);
    assert.equal((await result.json()).pageCount, 2);
  }
  const limited = await fetch(route(first), alice);
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get('retry-after'), /^\d+$/);
  assert.deepEqual(await limited.json(), { error: 'aco_account_limit' });
  assert.equal((await fetch(route(first), { headers: { 'X-Test-Account': 'account-b' } })).status, 200);
  assert.equal(transports, 1);
  assert.ok(logs.length > 12);
  assert.ok(logs.every(log => Object.keys(log).sort().join() === 'event,latencyMs,status,surface'));
});
