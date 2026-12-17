import test from 'node:test';
import assert from 'node:assert/strict';
import { createNewsRssReader, NEWS_FEEDS } from './integrations/news-rss.mjs';

const feed = 'stremio';
const entry = (index, body = '') =>
  `<item><title>News ${index}</title><link>https://blog.stremio.com/post-${index}/</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate>${body}</item>`;
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items}</channel></rss>`;
const response = (xml = rss(entry(1)), options = {}) =>
  new Response(xml, { status: 200, ...options });

test('only fixed feeds are fetched, with no cookies or automatic redirects', async () => {
  const calls = [];
  const reader = createNewsRssReader({
    fetchImpl: async (url, options) => {
      calls.push([url, options]);
      return response();
    },
  });
  const result = await reader.read({ feed });
  assert.equal(result.items.length, 1);
  assert.equal(result.feeds[0].id, feed);
  assert.equal(calls[0][0], NEWS_FEEDS[0].url);
  assert.equal(calls[0][1].redirect, 'manual');
  assert.equal(calls[0][1].credentials, 'omit');
  for (const filter of [
    { feed: 'https://127.0.0.1/' },
    { category: 'anything' },
    { feed, category: 'anime' },
  ]) {
    await assert.rejects(reader.read(filter), { code: 'invalid_filter' });
  }
  assert.equal(calls.length, 1);
});

test('returns bounded plain metadata, rejects unsafe links, and deduplicates', async () => {
  const badLinks = [
    'javascript:alert(1)',
    'http://blog.stremio.com/a',
    'https://127.0.0.1/',
    'https://blog.stremio.com.evil.example/a',
    'https://user:pass@blog.stremio.com/a',
    'https://blog.stremio.com:1234/a',
    'https://blog.stremio.com/\\evil',
  ];
  const bad = badLinks
    .map((link) => `<item><title>Bad</title><link>${link}</link></item>`)
    .join('');
  const text = '<title><![CDATA[<img src=x onerror=alert(1)>A &amp; B]]></title>';
  const first = `<item>${text}<link>https://blog.stremio.com/good/</link><description><![CDATA[<script>alert(1)</script><p>Hello &lt;b&gt;world&lt;/b&gt;</p>${'x'.repeat(700)}]]></description></item>`;
  const reader = createNewsRssReader({
    fetchImpl: async () =>
      response(rss(bad + first + first + Array.from({ length: 40 }, (_, i) => entry(i)).join(''))),
  });
  const result = await reader.read({ feed });
  assert.equal(result.items.length, 20);
  const item = result.items.find((value) => value.link.endsWith('/good/'));
  assert.equal(item.title, 'A & B');
  assert.match(item.summary, /^Hello world /);
  assert.ok(item.summary.length <= 500);
  assert.doesNotMatch(item.summary, /[<>]|alert/);
  assert.deepEqual(Object.keys(item).sort(), [
    'category',
    'feedId',
    'id',
    'link',
    'publishedAt',
    'summary',
    'title',
  ]);
  assert.equal(result.items.filter((value) => value.link.endsWith('/good/')).length, 1);
});

test('DOCTYPE and ENTITY declarations are rejected before the parser runs', async () => {
  for (const declaration of [
    '<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///private">]>',
    '<!ENTITY x "secret">',
    '<!doctype rss>',
  ]) {
    let parsed = false;
    const reader = createNewsRssReader({
      fetchImpl: async () => response(declaration + rss(entry(1))),
      parse: () => {
        parsed = true;
        return {};
      },
    });
    const result = await reader.read({ feed });
    assert.equal(result.errors[0].code, 'unsafe_xml');
    assert.equal(parsed, false);
    assert.deepEqual(result.items, []);
  }
});

test('redirect locations are never followed or returned to callers', async () => {
  let calls = 0;
  const reader = createNewsRssReader({
    fetchImpl: async () => {
      calls++;
      return new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/private' },
      });
    },
  });
  const result = await reader.read({ feed });
  assert.equal(calls, 1);
  assert.equal(result.errors[0].code, 'redirect_rejected');
  assert.doesNotMatch(JSON.stringify(result), /169\.254|private/);
});

test('declared and streamed oversized bodies are rejected', async () => {
  for (const options of [{ headers: { 'content-length': '600000' } }, {}]) {
    const reader = createNewsRssReader({
      fetchImpl: async () => response('x'.repeat(600000), options),
    });
    const result = await reader.read({ feed });
    assert.equal(result.errors[0].code, 'feed_too_large');
    assert.deepEqual(result.items, []);
  }
});

test('cache is single-flight, expires within fifteen minutes and protects its values', async () => {
  let clock = Date.parse('2026-11-02T10:00:00Z');
  let calls = 0;
  const reader = createNewsRssReader({
    now: () => clock,
    cacheTtlMs: 99_000_000,
    fetchImpl: async () => {
      calls++;
      return response();
    },
  });
  const results = await Promise.all(Array.from({ length: 8 }, () => reader.read({ feed })));
  assert.equal(calls, 1);
  results[0].items[0].title = 'mutated';
  assert.equal((await reader.read({ feed })).items[0].title, 'News 1');
  clock += 15 * 60_000;
  await reader.read({ feed });
  assert.equal(calls, 2);
});

test('conditional 304 refreshes verified data; expired failure does not serve stale news', async () => {
  let clock = Date.parse('2026-11-02T10:00:00Z');
  let calls = 0;
  const reader = createNewsRssReader({
    now: () => clock,
    cacheTtlMs: 10,
    fetchImpl: async (_, options) => {
      calls++;
      if (calls === 1) return response(rss(entry(1)), { headers: { etag: '"v1"' } });
      assert.equal(options.headers['If-None-Match'], '"v1"');
      if (calls === 2) return new Response(null, { status: 304 });
      throw new Error('private network details must not leak');
    },
  });
  await reader.read({ feed });
  clock += 10;
  const refreshed = await reader.read({ feed });
  assert.equal(refreshed.items.length, 1);
  assert.equal(refreshed.errors.length, 0);
  assert.equal(refreshed.feeds[0].lastSuccessfulAt, new Date(clock).toISOString());
  clock += 10;
  const failed = await reader.read({ feed });
  assert.deepEqual(failed.items, []);
  assert.equal(failed.errors[0].code, 'feed_unavailable');
  assert.doesNotMatch(JSON.stringify(failed), /private network/);
  assert.ok(failed.feeds[0].lastSuccessfulAt);
});

test('supports Atom alternate links and invalid dates without returning XML', async () => {
  const xml =
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Atom &amp; news</title><link rel="self" href="https://blog.stremio.com/feed"/><link rel="alternate" href="https://blog.stremio.com/atom"/><updated>not a date</updated><summary>&lt;p&gt;Text&lt;/p&gt;</summary></entry></feed>';
  const reader = createNewsRssReader({ fetchImpl: async () => response(xml) });
  const result = await reader.read({ feed });
  assert.equal(result.items[0].link, 'https://blog.stremio.com/atom');
  assert.equal(result.items[0].publishedAt, null);
  assert.equal(result.items[0].title, 'Atom & news');
  assert.equal(result.items[0].summary, 'Text');
});

test('invalid XML and HTML responses fail with sanitized errors', async () => {
  for (const xml of ['<rss><channel></rss>', '<html><body>Error details</body></html>']) {
    const reader = createNewsRssReader({ fetchImpl: async () => response(xml) });
    const result = await reader.read({ feed });
    assert.deepEqual(result.items, []);
    assert.ok(['invalid_xml', 'invalid_feed'].includes(result.errors[0].code));
    assert.doesNotMatch(JSON.stringify(result), /Error details/);
  }
});

test('a hung upstream is aborted after eight seconds', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  const reader = createNewsRssReader({
    fetchImpl: async (_, options) => {
      signal = options.signal;
      return new Promise(() => {});
    },
  });
  const pending = reader.read({ feed });
  context.mock.timers.tick(8000);
  const result = await pending;
  assert.equal(signal.aborted, true);
  assert.equal(result.errors[0].code, 'request_timeout');
});

test('combined news deduplicates canonical links without removing category entries', async () => {
  let calls = 0;
  const article = (slug, fragment = '') =>
    `<item><title>${slug}</title><link>https://variety.com/2026/${slug}/${fragment}</link></item>`;
  const reader = createNewsRssReader({
    fetchImpl: async (url) => {
      calls++;
      if (url.includes('/film/'))
        return response(rss(article('shared-story', '#film') + article('film-only')));
      if (url.includes('/tv/'))
        return response(rss(article('shared-story', '#tv') + article('tv-only')));
      return response(rss(''));
    },
  });
  const combined = await reader.read();
  assert.equal(combined.items.length, 3);
  assert.equal(combined.items.filter((item) => item.title === 'shared-story').length, 1);
  assert.equal(
    combined.items.find((item) => item.title === 'shared-story').link,
    'https://variety.com/2026/shared-story/',
  );
  for (const category of ['movies', 'tv']) {
    const result = await reader.read({ category });
    assert.equal(result.items.length, 2);
    assert.equal(result.items.find((item) => item.title === 'shared-story').category, category);
  }
  assert.equal(calls, NEWS_FEEDS.length);
});
