import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createTorboxRssManager, TorboxRssError } from './integrations/torbox.mjs';

const KEY = 'synthetic-private-key-12345';
const baseFeed = (changes = {}) => ({
  id: 7,
  name: 'Chosen feed',
  type: 'torrent',
  status: 'active',
  state: 'idle',
  do_regex: '(?!)',
  dont_regex: 'CAM|TS',
  dont_older_than: 7,
  scan_interval: 60,
  torrent_seeding: 3,
  last_checked: '2026-11-02T12:00:00Z',
  url: 'https://feeds.example.org/rss?private=DO_NOT_RETURN',
  auth_id: 'DO_NOT_RETURN',
  source: 'https://provider.example.org/DO_NOT_RETURN',
  status_message: 'DO_NOT_RETURN',
  ...changes,
});
const ok = (data) => Response.json({ success: true, data });
const errorCode = (code, status) => (error) => {
  assert(error instanceof TorboxRssError);
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  assert(!/DO_NOT_RETURN|synthetic-private|https?:/.test(error.message));
  return true;
};

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'streamio-rss-test-'));
  t.after(async () => {
    assert(
      resolve(directory).startsWith(resolve(tmpdir()) + '\\') ||
        resolve(directory).startsWith(resolve(tmpdir()) + '/'),
    );
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(join(directory, 'owner.json'), JSON.stringify({ apiKey: KEY }));
  const f = {
    directory,
    requests: [],
    feeds: options.feeds ?? [baseFeed()],
    items: options.items ?? [],
    time: 1000,
  };
  f.manager = createTorboxRssManager({
    directory,
    now: () => f.time,
    maxResponseBytes: options.maxResponseBytes,
    fetchImpl: async (url, init) => {
      assert(url.startsWith('https://api.torbox.app/v1/api/'));
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
      assert(init.signal instanceof AbortSignal);
      const request = {
        path: url.slice('https://api.torbox.app/v1/api/'.length),
        method: init.method,
        body: init.body && JSON.parse(init.body),
      };
      f.requests.push(request);
      if (options.fetchImpl) return options.fetchImpl(request, f);
      if (request.path === 'user/me?settings=true')
        return ok({ plan: 2, api_key: 'DO_NOT_RETURN', settings: {} });
      if (request.path === 'rss/getfeeds') return ok(f.feeds);
      if (request.path.startsWith('rss/getfeeditems?')) return ok(f.items);
      if (request.path === 'rss/addrss')
        f.feeds.push(baseFeed({ ...request.body, id: 8, type: request.body.rss_type }));
      if (request.path === 'rss/modifyrss') {
        const index = f.feeds.findIndex((feed) => feed.id === request.body.rss_feed_id);
        f.feeds[index] = { ...f.feeds[index], ...request.body, type: request.body.rss_type };
      }
      return ok(null);
    },
  });
  return f;
}

test('list exposes bounded approved metadata, caches safely and handles a missing connection', async (t) => {
  const f = await fixture(t, { feeds: Array.from({ length: 103 }, (_, id) => baseFeed({ id })) });
  const result = await f.manager.list('owner');
  assert.equal(result.feeds.length, 100);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.feeds[0], {
    id: '0',
    name: 'Chosen feed',
    type: 'torrent',
    status: 'active',
    state: 'idle',
    reviewOnly: true,
    autoDownload: false,
    filterMode: 'held',
    titleFilter: null,
    intervalMinutes: 60,
    olderThanDays: 7,
    seeding: 3,
    lastChecked: '2026-11-02T12:00:00.000Z',
  });
  assert(!JSON.stringify(result).includes('DO_NOT_RETURN'));
  result.feeds[0].name = 'Mutated by caller';
  assert.equal((await f.manager.list('owner')).feeds[0].name, 'Chosen feed');
  assert.equal(f.requests.length, 2);
  assert.deepEqual(await f.manager.list('viewer'), {
    connected: false,
    rssAvailable: false,
    feeds: [],
  });
  assert.equal(f.requests.length, 2);
});

test('items first verify current ownership and strip URLs, provider messages and excessive rows', async (t) => {
  const f = await fixture(t, {
    items: Array.from({ length: 101 }, (_, id) => ({
      id,
      name: 'Sintel',
      type: 'torrent',
      status: 'downloaded',
      downloaded: true,
      ignored: false,
      created_at: '2026-11-02T12:00:00Z',
      link: 'https://secret.invalid/DO_NOT_RETURN',
      rss_url: 'DO_NOT_RETURN',
      status_message: 'DO_NOT_RETURN',
    })),
  });
  const result = await f.manager.items('owner', '7');
  assert.equal(result.items.length, 100);
  assert.equal(result.truncated, true);
  assert.equal(result.feedId, '7');
  assert(!JSON.stringify(result).includes('DO_NOT_RETURN'));
  assert.deepEqual(
    f.requests.map((r) => r.path),
    ['rss/getfeeds', 'rss/getfeeditems?rss_feed_id=7'],
  );
  await assert.rejects(f.manager.items('owner', 8), errorCode('NOT_FOUND', 404));
  assert.equal(f.requests.at(-1).path, 'rss/getfeeds');
});

test('ownership is refreshed before mutation rather than trusted from the cached list', async (t) => {
  const f = await fixture(t);
  await f.manager.list('owner');
  f.feeds = [];
  await assert.rejects(f.manager.modify('owner', 7, { name: 'Updated' }), errorCode('NOT_FOUND'));
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0);
  await assert.rejects(f.manager.control('viewer', 7, 'pause'), errorCode('NOT_CONNECTED'));
});

test('adding defaults to atomic held downloads and refuses a duplicate before POST', async (t) => {
  const f = await fixture(t);
  const input = { url: 'https://feeds.example.net/new', name: 'New feed', type: 'torrent' };
  assert.deepEqual(await f.manager.add('owner', input), { ok: true });
  assert.deepEqual(f.requests.at(-1), {
    path: 'rss/addrss',
    method: 'POST',
    body: {
      url: input.url,
      name: input.name,
      do_regex: '(?!)',
      dont_regex: '',
      dont_older_than: 7,
      scan_interval: 60,
      pass_check: false,
      rss_type: 'torrent',
      torrent_seeding: 1,
    },
  });
  await assert.rejects(f.manager.add('owner', input), errorCode('DUPLICATE', 409));
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1);
});

test('literal title filters cannot inject regex and roundtrip while held or enabled', async (t) => {
  const f = await fixture(t);
  const title = 'Sintel (2010)';
  await f.manager.add('owner', {
    url: 'https://feeds.example.net/new',
    name: 'Sintel releases',
    type: 'torrent',
    titleFilter: title,
  });
  const heldPattern = f.requests.at(-1).body.do_regex;
  assert.equal(new RegExp(heldPattern).test('Sintel (2010)'), false);
  let result = await f.manager.list('owner');
  assert.equal(result.feeds[1].titleFilter, title);
  assert.equal(result.feeds[1].reviewOnly, true);
  await f.manager.modify('owner', 8, { autoDownload: true });
  const pattern = f.requests.at(-1).body.do_regex;
  assert.equal(new RegExp(pattern).test('SINTEL.(2010).1080p'), true);
  assert.equal(new RegExp(pattern).test('Other film 2010'), false);
  result = await f.manager.list('owner');
  assert.equal(result.feeds[1].filterMode, 'title');
  assert.equal(result.feeds[1].autoDownload, true);
  await f.manager.modify('owner', 8, { autoDownload: true, titleFilter: 'Sintel|.*' });
  assert.equal(new RegExp(f.requests.at(-1).body.do_regex).test('Unrelated movie'), false);
});

test('enabling requires a selected title and custom filters cannot be refreshed or resumed broadly', async (t) => {
  const f = await fixture(t, { feeds: [baseFeed({ do_regex: '(?!)|.*' })] });
  assert.equal((await f.manager.list('owner')).feeds[0].filterMode, 'custom');
  for (const action of [
    () => f.manager.modify('owner', 7, { autoDownload: true }),
    () => f.manager.control('owner', 7, 'resume'),
    () => f.manager.control('owner', 7, 'refresh'),
  ]) {
    await assert.rejects(action(), errorCode('TITLE_REQUIRED', 400));
  }
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0);
  await f.manager.control('owner', 7, 'hold');
  assert.equal(f.requests.at(-1).body.do_regex, '(?!)');
  assert.equal((await f.manager.list('owner')).feeds[0].autoDownload, false);
});

test('partial modifications send a complete allowed settings object without replacing excluded fields', async (t) => {
  const f = await fixture(t);
  await f.manager.modify('owner', 7, { name: 'Chosen title releases', intervalMinutes: 30 });
  assert.deepEqual(f.requests.at(-1), {
    path: 'rss/modifyrss',
    method: 'POST',
    body: {
      rss_feed_id: 7,
      name: 'Chosen title releases',
      do_regex: '(?!)',
      dont_regex: 'CAM|TS',
      dont_older_than: 7,
      scan_interval: 30,
      pass_check: false,
      rss_type: 'torrent',
      torrent_seeding: 3,
    },
  });
});

test('pause, resume and refresh use documented operations; hold does not change scan status', async (t) => {
  const f = await fixture(t);
  for (const [input, expected] of [
    ['pause', 'pause'],
    ['resume', 'resume'],
    ['refresh', 'update'],
  ]) {
    await f.manager.control('owner', 7, input);
    assert.deepEqual(f.requests.at(-1), {
      path: 'rss/controlrss',
      method: 'POST',
      body: { rss_feed_id: 7, operation: expected },
    });
  }
  assert.throws(() => f.manager.control('owner', 7, 'delete'), errorCode('INVALID_INPUT'));
});

test('unsafe IDs, URLs, unbounded filters and options fail before any network request', async (t) => {
  const f = await fixture(t);
  for (const id of ['../owner', '7?rss_feed_id=1', '1e2', -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => f.manager.items('owner', id), errorCode('INVALID_INPUT'));
  const valid = { url: 'https://feeds.example.org/rss', name: 'Selected feed', type: 'torrent' };
  for (const bad of [
    { url: 'http://feeds.example.org/rss' },
    { url: 'https://user:pass@feeds.example.org/rss' },
    { url: 'https://127.0.0.1/rss' },
    { url: 'https://[::1]/rss' },
    { url: 'https://host.local/rss' },
    { url: 'https://localhost./rss' },
    { url: 'https://feeds.example.org:444/rss' },
    { url: 'https://feeds.example.org/rss#secret' },
    { name: '<img src=x>' },
    { type: 'arbitrary' },
    { intervalMinutes: 9 },
    { intervalMinutes: 1441 },
    { olderThanDays: 0 },
    { autoDownload: 'true' },
    { autoDownload: true },
    { autoDownload: true, titleFilter: '.*' },
    { autoDownload: true, titleFilter: 'provider.example.org/private-token' },
    { pass_check: true },
    { do_regex: '.*' },
  ])
    assert.throws(
      () => f.manager.add('owner', { ...valid, ...bad }),
      (error) => error instanceof TorboxRssError,
    );
  assert.throws(() => f.manager.modify('owner', 7, { url: valid.url }), errorCode('INVALID_INPUT'));
  assert.equal(f.requests.length, 0);
});

test('provider errors are typed and never copy upstream detail, URLs or credentials', async (t) => {
  for (const [provider, code, status] of [
    ['BAD_TOKEN', 'PROVIDER_AUTH', 503],
    ['PLAN_RESTRICTED_FEATURE', 'PLAN_REQUIRED', 403],
    ['DUPLICATE_ITEM', 'DUPLICATE', 409],
    ['BOZO_RSS_FEED', 'FEED_REJECTED', 422],
    ['OTHER', 'PROVIDER_UNAVAILABLE', 503],
  ]) {
    const f = await fixture(t, {
      fetchImpl: () =>
        Response.json(
          {
            success: false,
            error: provider,
            detail: 'https://provider.invalid/DO_NOT_RETURN synthetic-private-key-12345',
          },
          { status: 500 },
        ),
    });
    await assert.rejects(f.manager.list('owner'), errorCode(code, status));
  }
});

test('response limit applies while streaming and cancels the body; malformed JSON is sanitized', async (t) => {
  let cancelled = false;
  const f = await fixture(t, {
    maxResponseBytes: 64,
    fetchImpl: () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode('x'.repeat(128)));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  await assert.rejects(f.manager.list('owner'), errorCode('PROVIDER_RESPONSE', 502));
  assert.equal(cancelled, true);
  const broken = await fixture(t, { fetchImpl: () => new Response('DO_NOT_RETURN') });
  await assert.rejects(broken.manager.list('owner'), errorCode('PROVIDER_RESPONSE'));
});

test('network failures and redirected responses are rejected without leaking exception messages', async (t) => {
  const f = await fixture(t, {
    fetchImpl: () => {
      throw Error('DO_NOT_RETURN');
    },
  });
  await assert.rejects(f.manager.list('owner'), errorCode('PROVIDER_UNAVAILABLE'));
  const redirected = await fixture(t, {
    fetchImpl: () => {
      const response = ok({ plan: 2 });
      Object.defineProperty(response, 'redirected', { value: true });
      return response;
    },
  });
  await assert.rejects(redirected.manager.list('owner'), errorCode('PROVIDER_RESPONSE'));
});

test('provider request budget is bounded and refreshes after the window', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 15; i++) await f.manager.items('owner', 7);
  await assert.rejects(f.manager.items('owner', 7), errorCode('RATE_LIMITED', 429));
  assert.equal(f.requests.length, 30);
  f.time += 60_001;
  await f.manager.items('owner', 7);
  assert.equal(f.requests.length, 32);
});

test('concurrent mutations cannot race their read-modify-write sequence', async (t) => {
  let release;
  const f = await fixture(t, {
    fetchImpl: (request) =>
      request.path === 'rss/getfeeds'
        ? new Promise((resolve) => {
            release = () => resolve(ok([baseFeed()]));
          })
        : ok(null),
  });
  const first = f.manager.modify('owner', 7, { name: 'Changed' });
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(f.manager.control('owner', 7, 'pause'), errorCode('BUSY', 409));
  release();
  assert.deepEqual(await first, { ok: true });
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1);
});

test('non-Pro list does not fetch RSS and malformed private configuration never goes upstream', async (t) => {
  const f = await fixture(t, { fetchImpl: () => ok({ plan: 1 }) });
  assert.equal((await f.manager.list('owner')).rssAvailable, false);
  assert.equal(f.requests.length, 1);
  await writeFile(join(f.directory, 'owner.json'), JSON.stringify({ apiKey: 'bad' }));
  await assert.rejects(f.manager.control('owner', 7, 'pause'), errorCode('PROVIDER_AUTH'));
  assert.equal(f.requests.length, 1);
});

test('provider-controlled display fields cannot expose embedded raw URLs or HTML', async (t) => {
  const f = await fixture(t, {
    feeds: [baseFeed({ name: '<b>Feed</b> https://provider.invalid/DO_NOT_RETURN' })],
    items: [
      { id: 1, name: 'Film provider.invalid/DO_NOT_RETURN', type: 'torrent', status: 'unknown' },
    ],
  });
  const list = await f.manager.list('owner');
  const items = await f.manager.items('owner', 7);
  assert(!JSON.stringify([list, items]).includes('DO_NOT_RETURN'));
  assert(!list.feeds[0].name.includes('<b>'));
});
