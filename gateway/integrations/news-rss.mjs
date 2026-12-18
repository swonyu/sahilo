import { providerFetch } from '../provider-policy.mjs';
import { createHash } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

const MAX_XML_BYTES = 512 * 1024;
const MAX_CACHE_MS = 15 * 60_000;
const ERROR_CACHE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_ITEMS = 20;

// Publisher-owned feeds, verified as RSS on 2026-11-02. Caller input only selects
// an ID from this list; it can never become a fetch URL or an article fetch.
export const NEWS_FEEDS = Object.freeze([
  Object.freeze({
    id: 'stremio',
    name: 'Stremio Blog',
    category: 'stremio',
    url: 'https://blog.stremio.com/feed/',
    hosts: Object.freeze(['blog.stremio.com']),
  }),
  Object.freeze({
    id: 'variety-film',
    name: 'Variety Film',
    category: 'movies',
    url: 'https://variety.com/v/film/feed/',
    hosts: Object.freeze(['variety.com', 'www.variety.com']),
  }),
  Object.freeze({
    id: 'variety-tv',
    name: 'Variety TV',
    category: 'tv',
    url: 'https://variety.com/v/tv/feed/',
    hosts: Object.freeze(['variety.com', 'www.variety.com']),
  }),
  Object.freeze({
    id: 'anime-news-network',
    name: 'Anime News Network',
    category: 'anime',
    url: 'https://www.animenewsnetwork.com/all/rss.xml?ann-edition=us',
    hosts: Object.freeze(['www.animenewsnetwork.com', 'animenewsnetwork.com']),
  }),
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  removeNSPrefix: true,
  trimValues: true,
});

function parseXml(text) {
  if (XMLValidator.validate(text) !== true) throw new Error('invalid_xml');
  return parser.parse(text);
}

const entities = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
});

function scalar(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value['#text'] === 'string')
    return value['#text'];
  return '';
}

function decodeEntities(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()] ?? match;
    const hex = entity[1]?.toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : ' ';
  });
}

export function plainText(value, limit) {
  let text = scalar(value).slice(0, 20_000);
  // Decode before discarding markup, including double-escaped publisher HTML.
  // Final angle-bracket removal also covers incomplete/malformed markup. These
  // are plain-text fields, never HTML to insert into a page.
  for (let i = 0; i < 3; i++) text = decodeEntities(text);
  text = text
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[^\x20-\x7e\xa0-\uffff]|[<>\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, limit);
}

function articleUrl(value, feed) {
  const input = decodeEntities(scalar(value)).trim();
  if (!input || input.length > 2048 || /[^\x21-\x7e\x80-\uffff]|\\/.test(input)) return null;
  try {
    const url = new URL(input);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !feed.hosts.includes(url.hostname)
    )
      return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

const array = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);

function itemLink(item, feed) {
  for (const link of array(item.link)) {
    if (link && typeof link === 'object' && link['@_href']) {
      if (link['@_rel'] && link['@_rel'] !== 'alternate') continue;
      const url = articleUrl(link['@_href'], feed);
      if (url) return url;
    } else {
      const url = articleUrl(link, feed);
      if (url) return url;
    }
  }
  return null;
}

function dateValue(item) {
  const value = scalar(item.pubDate ?? item.published ?? item.updated ?? item.date).slice(0, 100);
  const date = Date.parse(value);
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
}

function metadata(document, feed) {
  const channel = document?.rss?.channel;
  const records = channel
    ? array(channel.item)
    : document?.feed
      ? array(document.feed.entry)
      : null;
  if (!records) throw new Error('invalid_feed');
  const items = [];
  const seen = new Set();
  // Bound work even if a feed contains many tiny entries inside the byte limit.
  for (const item of records.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const title = plainText(item.title, 200);
    const link = itemLink(item, feed);
    if (!title || !link || seen.has(link)) continue;
    seen.add(link);
    items.push({
      id: createHash('sha256').update(`${feed.id}\n${link}`).digest('hex').slice(0, 24),
      feedId: feed.id,
      category: feed.category,
      title,
      link,
      publishedAt: dateValue(item),
      summary: plainText(item.description ?? item.summary ?? item.encoded, 500),
    });
    if (items.length === MAX_ITEMS) break;
  }
  return items;
}

async function boundedText(response, controller) {
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > MAX_XML_BYTES) {
    controller.abort();
    throw new Error('feed_too_large');
  }
  if (!response.body?.getReader) throw new Error('invalid_response');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_XML_BYTES) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new Error('feed_too_large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  // A null byte also rejects UTF-16 input that might conceal declarations from
  // the UTF-8 check. External entities are never needed by these feeds.
  if (text.includes('\0') || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) {
    throw new Error('unsafe_xml');
  }
  return text;
}

function safeError(error) {
  const codes = new Set([
    'redirect_rejected',
    'feed_too_large',
    'unsafe_xml',
    'invalid_xml',
    'invalid_feed',
    'invalid_response',
    'feed_unavailable',
    'request_timeout',
  ]);
  return codes.has(error?.message) ? error.message : 'feed_unavailable';
}

function invalidFilter() {
  const error = new TypeError('Unknown news feed or category.');
  error.code = 'invalid_filter';
  return error;
}

export function createNewsRssReader({
  fetchImpl = providerFetch,
  now = Date.now,
  cacheTtlMs = MAX_CACHE_MS,
  parse = parseXml,
} = {}) {
  if (typeof fetchImpl !== 'function' || typeof now !== 'function' || typeof parse !== 'function') {
    throw new TypeError('Invalid news reader configuration.');
  }
  const ttl = Number.isFinite(cacheTtlMs)
    ? Math.min(MAX_CACHE_MS, Math.max(1, cacheTtlMs))
    : MAX_CACHE_MS;
  const cache = new Map();
  const pending = new Map();
  const timestamp = () => new Date(now()).toISOString();

  async function refresh(feed, previous) {
    const controller = new AbortController();
    let timer;
    const task = async () => {
      const headers = {
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
      };
      if (previous?.etag) headers['If-None-Match'] = previous.etag;
      const response = await fetchImpl(feed.url, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers,
        signal: controller.signal,
      });
      if (
        response.redirected ||
        (response.status >= 300 && response.status < 400 && response.status !== 304)
      ) {
        await response.body?.cancel().catch(() => {});
        throw new Error('redirect_rejected');
      }
      if (response.status === 304 && previous?.etag && !previous.error) {
        const checkedAt = timestamp();
        return { ...previous, checkedAt, successfulAt: checkedAt, expiresAt: now() + ttl };
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new Error('feed_unavailable');
      }
      const text = await boundedText(response, controller);
      let document;
      try {
        document = parse(text);
      } catch {
        throw new Error('invalid_xml');
      }
      const items = metadata(document, feed);
      const etag = response.headers.get('etag');
      const checkedAt = timestamp();
      return {
        items,
        checkedAt,
        successfulAt: checkedAt,
        expiresAt: now() + ttl,
        error: null,
        etag: etag && etag.length <= 200 && !/[\r\n]/.test(etag) ? etag : null,
      };
    };
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('request_timeout'));
        }, REQUEST_TIMEOUT_MS);
      });
      return await Promise.race([task(), timeout]);
    } catch (error) {
      return {
        items: [],
        checkedAt: timestamp(),
        successfulAt: previous?.successfulAt ?? null,
        expiresAt: now() + Math.min(ttl, ERROR_CACHE_MS),
        error: safeError(error),
        etag: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function load(feed) {
    const previous = cache.get(feed.id);
    if (previous && previous.expiresAt > now()) return previous;
    if (!pending.has(feed.id)) {
      pending.set(
        feed.id,
        refresh(feed, previous)
          .then((result) => {
            cache.set(feed.id, result);
            return result;
          })
          .finally(() => pending.delete(feed.id)),
      );
    }
    return pending.get(feed.id);
  }

  async function read({ category, feed } = {}) {
    if (
      (category !== undefined && !NEWS_FEEDS.some((value) => value.category === category)) ||
      (feed !== undefined && !NEWS_FEEDS.some((value) => value.id === feed))
    )
      throw invalidFilter();
    const selected = NEWS_FEEDS.filter(
      (value) => (!category || value.category === category) && (!feed || value.id === feed),
    );
    if (!selected.length) throw invalidFilter();
    const values = await Promise.all(selected.map(load));
    const result = { feeds: [], items: [], errors: [], checkedAt: timestamp() };
    selected.forEach((source, index) => {
      const value = values[index];
      result.feeds.push({
        id: source.id,
        name: source.name,
        category: source.category,
        url: source.url,
        lastCheckedAt: value.checkedAt,
        lastSuccessfulAt: value.successfulAt,
      });
      result.items.push(...value.items.map((item) => ({ ...item })));
      if (value.error)
        result.errors.push({
          feedId: source.id,
          code: value.error,
          message: 'This news feed is temporarily unavailable.',
        });
    });
    result.items.sort(
      (a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0),
    );
    // A publisher may syndicate one article into multiple category feeds. Use
    // the sanitized canonical URL, not its feed-specific ID, in combined views.
    // Filter copies only: cached category feeds must retain their own entries.
    const links = new Set();
    result.items = result.items.filter((item) => {
      if (links.has(item.link)) return false;
      links.add(item.link);
      return true;
    });
    return result;
  }

  return Object.freeze({ read });
}
