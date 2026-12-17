import { providerFetch } from '../provider-policy.mjs';
// Supported public adapter for Taddy-hosted SSS comic feeds. Only metadata is fetched.
const UUID_PATTERN = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const TADDY_UUID = new RegExp(`^${UUID_PATTERN}$`);
const FEED_BASE = 'https://taddy.org/feeds/sss/comicseries/';
const CREATOR_BASE = 'https://taddy.org/feeds/sss/creator/';
const FEED_URL = new RegExp(`^${FEED_BASE.replaceAll('.', '\\.')}(${UUID_PATTERN})$`);
export const TADDY_SOURCE = 'taddy-sss';
export const TADDY_RIGHTS_URL = 'https://3s-docs.org/creator-friendly-copyright-notice';
export const TADDY_POLICY_URL = 'https://taddy.org/terms-of-service/developer-policy';
export const TADDY_MEDIA_ORIGINS = Object.freeze(['https://ax1.taddy.org', 'https://ay1.taddy.org']);
const STORY_BASE = new RegExp(`^https://ay1\\.taddy\\.org/(${UUID_PATTERN})/(${UUID_PATTERN})/(${UUID_PATTERN})/$`);
const COVER_BASE = new RegExp(`^https://ax1\\.taddy\\.org/(${UUID_PATTERN})/(${UUID_PATTERN})/$`);
const FILE = /^[a-z0-9_-]{1,80}\.(?:webp|jpe?g|png|gif)$/i;
const MAX_BYTES = 768 * 1024;
const MAX_ISSUES = 240;
const MAX_PAGES = 240;
const MAX_STORIES = 2000;
const MAX_CACHE = 24;
const RESTRICTED_RATINGS = new Set(['COMICSERIES_ADULTS', 'COMICSERIES_EROTICA']);
const RIGHTS = new Set([TADDY_RIGHTS_URL, `Copyright notice available at ${TADDY_RIGHTS_URL}`,
  `Copyright notice available at ${TADDY_RIGHTS_URL.replace('https:', 'http:')}`]);

const ERRORS = {
  invalid_source: [400, 'Enter a canonical Taddy comic feed URL: https://taddy.org/feeds/sss/comicseries/<UUID>.'],
  source_not_public: [422, 'This feed does not explicitly permit public reading here.'],
  unsupported_feed: [422, 'This feed is missing supported comic or image metadata.'],
  source_missing: [404, 'This feed is no longer available from Taddy.'],
  source_busy: [503, 'Taddy is busy. Try again shortly.'],
  source_unavailable: [503, 'The feed could not be verified. Try again shortly.'],
};
export class MangaPublicFeedError extends Error {
  constructor(code) {
    const [status, message] = ERRORS[code] || ERRORS.source_unavailable;
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = code => { throw new MangaPublicFeedError(code); };
export function taddyFeedId(value) {
  if (typeof value !== 'string' || value.length !== FEED_BASE.length + 36 || !FEED_URL.test(value)) fail('invalid_source');
  return value.slice(FEED_BASE.length);
}
export function taddyFeedUrl(id) {
  if (typeof id !== 'string' || id.length !== 36 || !TADDY_UUID.test(id)) fail('invalid_source');
  return FEED_BASE + id;
}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const uuid = value => typeof value === 'string' && value.length === 36 && TADDY_UUID.test(value);
const plain = (value, max) => typeof value === 'string'
  ? value.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() : '';
const restricted = entry => ['blocked', 'isBlocked', 'deleted', 'isDeleted', 'removed', 'isRemoved', 'isExclusive', 'exclusive', 'isPrivate', 'isPaid', 'requiresPayment']
  .some(key => Object.hasOwn(entry, key) && entry[key] !== false) ||
  ['BLOCKED', 'DELETED', 'REMOVED', 'EXCLUSIVE', 'PRIVATE', 'UNPUBLISHED'].includes(String(entry.status || '').toUpperCase()) ||
  Object.hasOwn(entry, 'scopesForExclusiveContent') || Object.hasOwn(entry, 'dateExclusiveContentIsAvailable');
function image(details, kind, seriesId, issueId) {
  if (!record(details) || typeof details.base_url !== 'string' || details.base_url.length > 180) return null;
  const match = (kind === 'story' ? STORY_BASE : COVER_BASE).exec(details.base_url);
  const name = details[kind];
  if (!match || match[1] !== seriesId || (issueId && match[2] !== issueId) || typeof name !== 'string' ||
      name.length > 85 || !FILE.test(name) || /\s/.test(name) || /\s/.test(details.base_url)) return null;
  return details.base_url + name;
}
export function isTaddyStoryUrl(value, bookId) {
  if (typeof value !== 'string' || typeof bookId !== 'string' || value.length > 265) return false;
  const last = value.lastIndexOf('/') + 1;
  const parts = STORY_BASE.exec(value.slice(0, last));
  return Boolean(parts && !/\s/.test(value) && FILE.test(value.slice(last)) &&
    bookId === `${TADDY_SOURCE}-${parts[1]}_${parts[2]}`);
}
export function parseTaddyFeed(payload, id) {
  const sourceUrl = taddyFeedUrl(id);
  if (!record(payload) || payload['@type'] !== 'ComicSeries' || payload.identifier !== id || payload.url !== sourceUrl) fail('unsupported_feed');
  if (!RIGHTS.has(payload.copyrightNotice) || restricted(payload) || RESTRICTED_RATINGS.has(payload.contentRating)) fail('source_not_public');
  const title = plain(payload.name, 200);
  if (!title || !Array.isArray(payload.issues) || !payload.issues.length || payload.issues.length > MAX_ISSUES) fail('unsupported_feed');
  const creators = Array.isArray(payload.creators) ? payload.creators.slice(0, 12)
    .filter(item => record(item) && uuid(item.identifier) && item.url === CREATOR_BASE + item.identifier)
    .map(item => ({ name: plain(item.name, 120) || null, url: item.url })) : [];
  const creatorNames = [...new Set(creators.map(item => item.name).filter(Boolean))];
  const feedOwner = plain(payload.feedOwnerName, 120);
  const attribution = creatorNames.length ? `By ${creatorNames.join(', ')}` :
    feedOwner ? `Feed by ${feedOwner}` : 'Copyright belongs to the creators listed in the original feed.';
  const issueIds = new Set(), storyIds = new Set(), issues = [];
  let storyCount = 0;
  for (const issue of payload.issues) {
    if (!record(issue)) fail('unsupported_feed');
    if (!uuid(issue.identifier) || issueIds.has(issue.identifier)) fail('unsupported_feed');
    issueIds.add(issue.identifier);
    if (restricted(issue) || RESTRICTED_RATINGS.has(issue.contentRating) || (Object.hasOwn(issue, 'copyrightNotice') && !RIGHTS.has(issue.copyrightNotice))) continue;
    if (issue['@type'] !== 'ComicIssue' || !plain(issue.name, 200) || !Array.isArray(issue.stories) ||
        !issue.stories.length || issue.stories.length > MAX_PAGES) fail('unsupported_feed');
    storyCount += issue.stories.length;
    if (storyCount > MAX_STORIES) fail('unsupported_feed');
    const pages = issue.stories.map(story => {
      if (!record(story) || story['@type'] !== 'ComicStory' || !uuid(story.identifier) || storyIds.has(story.identifier) ||
          restricted(story) || (Object.hasOwn(story, 'copyrightNotice') && !RIGHTS.has(story.copyrightNotice))) fail('unsupported_feed');
      storyIds.add(story.identifier);
      const url = image(story.storyImage, 'story', id, issue.identifier);
      if (!url) fail('unsupported_feed');
      return url;
    });
    issues.push({ id: issue.identifier, title: plain(issue.name, 200), pages });
  }
  if (!issues.length) fail('source_not_public');
  return {
    id, title, description: plain(payload.description, 1200), issues, creators, attribution, sourceUrl,
    license: 'Creator-Friendly Copyright Notice', licenseUrl: TADDY_RIGHTS_URL, policyUrl: TADDY_POLICY_URL,
    coverUrl: image(payload.coverImage, 'cover_md', id),
    direction: payload.seriesLayout === 'RIGHT_TO_LEFT' || payload.inLanguage === 'ARABIC' ? 'rtl' : 'ltr',
    ...(payload.seriesLayout === 'VERTICAL_SCROLL_TOP_TO_BOTTOM' ? { layout: 'webtoon' } : {}),
  };
}

async function boundedJson(response, signal) {
  const size = response.headers.get('content-length');
  if ((size !== null && (!/^\d+$/.test(size) || Number(size) > MAX_BYTES)) || !response.body) fail('unsupported_feed');
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const chunks = [];
  let count = 0;
  try {
    for (;;) {
      if (signal.aborted) fail('source_unavailable');
      const { done, value } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > MAX_BYTES) fail('unsupported_feed');
      chunks.push(value);
    }
    if (signal.aborted) fail('source_unavailable');
    try { return JSON.parse(Buffer.concat(chunks, count).toString('utf8')); } catch { fail('unsupported_feed'); }
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}

export function createTaddyFeeds({ transport = providerFetch, now = Date.now, logger = console, ttlMs = 120_000, timeoutMs = 5_000 } = {}) {
  const cache = new Map(), pending = new Map();
  let active = 0, recent = [], retryAt = 0;
  const log = (event, started, code) => logger[code ? 'warn' : 'info']?.(JSON.stringify({
    surface: 'manga', provider: TADDY_SOURCE, event, latencyMs: Math.max(0, now() - started), ...(code ? { code } : {}),
  }));
  const remember = (id, entry) => {
    cache.delete(id);
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(id, entry);
  };
  async function get(id) {
    const url = taddyFeedUrl(id);
    const cached = cache.get(id);
    if (cached?.until > now()) {
      remember(id, cached);
      if (cached.error) fail(cached.error);
      return cached.feed;
    }
    cache.delete(id);
    if (pending.has(id)) return pending.get(id);
    const started = now();
    recent = recent.filter(time => started - time < 60_000);
    if (active >= 4 || retryAt > started || recent.length >= 48) fail('source_busy');
    recent.push(started);
    active++;
    const controller = new AbortController();
    let response, timer;
    const task = Promise.race([
      new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new MangaPublicFeedError('source_unavailable')); }, timeoutMs);
      }),
      (async () => {
        response = await transport(url, { method: 'GET', headers: { Accept: 'application/json, application/ld+json' },
          signal: controller.signal, redirect: 'manual', credentials: 'omit', cache: 'no-store' });
        if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); fail('source_unavailable'); }
        if (response.redirected || (response.url && response.url !== url)) fail('source_unavailable');
        if ([404, 410].includes(response.status)) fail('source_missing');
        if ([401, 403, 451].includes(response.status)) fail('source_not_public');
        if (response.status === 429) {
          const retry = response.headers.get('retry-after');
          const delay = /^\d{1,8}$/.test(retry || '') ? Number(retry) * 1000 : Date.parse(retry) - now();
          retryAt = Math.max(retryAt, now() + (Number.isFinite(delay) ? Math.max(20_000, Math.min(300_000, delay)) : 60_000));
          fail('source_busy');
        }
        if (response.status !== 200) fail('source_unavailable');
        const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (!['application/json', 'application/ld+json'].includes(mime)) fail('unsupported_feed');
        return parseTaddyFeed(await boundedJson(response, controller.signal), id);
      })(),
    ]).then(feed => {
      remember(id, { feed, until: now() + ttlMs });
      log('public_feed_verified', started);
      return feed;
    }, error => {
      const code = error instanceof MangaPublicFeedError ? error.code : 'source_unavailable';
      remember(id, { error: code, until: now() + Math.min(ttlMs, 20_000) });
      log('public_feed_rejected', started, code);
      fail(code);
    }).finally(() => {
      clearTimeout(timer);
      controller.abort();
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      pending.delete(id);
      active--;
    });
    pending.set(id, task);
    return task;
  }
  return { get, evict: id => cache.delete(id) };
}
