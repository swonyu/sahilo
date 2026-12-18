import { providerFetch } from '../provider-policy.mjs';
import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { validUsername } from '../store.mjs';

const TORBOX_API_BASE_URL = 'https://api.torbox.app/v1/api/';
const TORBOX_PLAN_NAMES = { 0: 'Free', 1: 'Essential', 2: 'Pro', 3: 'Standard' };
const truncateText = (value, max = 120) => displayText(value, max);

// Never return TorBox's whole account response: it contains other integration
// credentials, email addresses, and configured URLs. Keep this allowlist narrow.
export function summarizeTorboxAccount(user, feeds) {
  const settings = user.settings || {};
  return {
    connected: true,
    plan: TORBOX_PLAN_NAMES[user.plan] || 'Unknown',
    rssAvailable: user.plan === 2,
    subscribed: user.is_subscribed === true,
    checkedAt: new Date().toISOString(),
    settings: {
      rssNotifications: settings.rss_notifications === true,
      personalMedia: settings.stremio_disable_your_media_streams === false,
      archiveStreams: settings.stremio_allow_zipped === true,
      webdavFolders: settings.webdav_use_folder_view === true,
    },
    feeds: (Array.isArray(feeds) ? feeds : []).slice(0, 100).map((feed) => ({
      name: truncateText(feed.name),
      type: ['torrent', 'usenet', 'webdl'].includes(feed.type) ? feed.type : 'unknown',
      status: ['active', 'paused', 'error'].includes(feed.status) ? feed.status : 'unknown',
      reviewOnly: heldFilter(feed.do_regex),
      intervalMinutes: Number.isFinite(feed.scan_interval) ? feed.scan_interval : null,
    })),
  };
}

const HOLD = '(?!)';
const TITLE_PREFIX = '(^|[^A-Za-z0-9])';
const TITLE_SUFFIX = '([^A-Za-z0-9]|$)';
const TYPES = ['torrent', 'usenet', 'webdl'];
const ERRORS = {
  INVALID_INPUT: [400, 'Check the feed settings and selected title.'],
  NOT_CONNECTED: [409, 'Connect TorBox for this account first.'],
  NOT_FOUND: [404, 'That feed is not available for this account.'],
  DUPLICATE: [409, 'That feed is already configured.'],
  TITLE_REQUIRED: [400, 'Choose a specific title before enabling downloads or scanning this feed.'],
  PLAN_REQUIRED: [403, 'RSS requires a TorBox Pro account.'],
  RATE_LIMITED: [429, 'Please wait before making another TorBox request.'],
  BUSY: [409, 'A TorBox request is already in progress.'],
  PROVIDER_AUTH: [503, 'TorBox authentication is unavailable. Check the private connection.'],
  FEED_REJECTED: [422, 'TorBox could not accept that feed.'],
  PROVIDER_RESPONSE: [502, 'TorBox returned an unsupported response.'],
  PROVIDER_UNAVAILABLE: [503, 'TorBox is unavailable. Refresh status before retrying a change.'],
};

export class TorboxRssError extends Error {
  constructor(code) {
    const [status, message] = ERRORS[code] || ERRORS.PROVIDER_UNAVAILABLE;
    super(message);
    this.name = 'TorboxRssError';
    this.code = Object.hasOwn(ERRORS, code) ? code : 'PROVIDER_UNAVAILABLE';
    this.status = status;
  }
}
const fail = (code) => {
  throw new TorboxRssError(code);
};
const enumValue = (value, allowed) => (allowed.includes(value) ? value : 'unknown');
const safeNumber = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
const safeDate = (value) =>
  typeof value === 'string' &&
  value.length <= 40 &&
  /^\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?$/.test(value) &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

// Provider display fields can themselves contain URLs; never forward them as text.
function displayText(value, max = 120) {
  return typeof value === 'string'
    ? value
        .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|magnet:|www\.)\S+/gi, '[link omitted]')
        .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[\S]*)?/gi, '[link omitted]')
        .replace(/<[^>]*>/g, '')
        .replace(/[^\x20-\x7e\x80-\uffff]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
}

function titleValue(value) {
  if (typeof value !== 'string' || value.length > 120 || /[^\x20-\x7e\x80-\uffff]/.test(value))
    fail('INVALID_INPUT');
  const title = value.trim().replace(/\s+/g, ' ');
  if (
    title.length < 2 ||
    (title.match(/\p{L}/gu) || []).length < 2 ||
    /[<>]|:\/\/|www\./i.test(title) ||
    displayText(title) !== title
  )
    fail('TITLE_REQUIRED');
  return title;
}

function titleRegex(title) {
  const middle = [...title]
    .map((char) => {
      if (/[a-z]/i.test(char)) {
        const other = char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase();
        return `[${char}${other}]`;
      }
      if (char === ' ') return '[\\s._-]+';
      return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return TITLE_PREFIX + middle + TITLE_SUFFIX;
}

// Recognize only our reversible literal-title pattern, never arbitrary provider regex.
function filterTitle(value) {
  if (typeof value !== 'string' || value.length > 1200) return null;
  const pattern = value.startsWith(HOLD) ? value.slice(HOLD.length) : value;
  if (!pattern.startsWith(TITLE_PREFIX) || !pattern.endsWith(TITLE_SUFFIX)) return null;
  const middle = pattern.slice(TITLE_PREFIX.length, -TITLE_SUFFIX.length);
  let title = '';
  for (let i = 0; i < middle.length;) {
    if (middle.startsWith('[\\s._-]+', i)) {
      title += ' ';
      i += 8;
    } else if (/^\[[a-zA-Z]{2}\]/.test(middle.slice(i))) {
      title += middle[i + 1];
      i += 4;
    } else if (middle[i] === '\\' && i + 1 < middle.length) {
      title += middle[i + 1];
      i += 2;
    } else {
      title += middle[i];
      i++;
    }
  }
  try {
    return titleValue(title) === title && titleRegex(title) === pattern ? title : null;
  } catch {
    return null;
  }
}

function heldFilter(value) {
  return (
    value === HOLD ||
    (typeof value === 'string' && value.startsWith(HOLD) && filterTitle(value) !== null)
  );
}

function feedId(value, code = 'INVALID_INPUT') {
  if (typeof value === 'string' && /^(?:0|[1-9]\d{0,15})$/.test(value)) value = Number(value);
  if (safeNumber(value) === null) fail(code);
  return value;
}

function summarizeFeed(feed) {
  const title = filterTitle(feed.do_regex);
  const held = heldFilter(feed.do_regex);
  return {
    id: String(feedId(feed.id, 'PROVIDER_RESPONSE')),
    name: displayText(feed.name),
    type: enumValue(feed.type, TYPES),
    status: enumValue(feed.status, ['active', 'paused', 'error']),
    state: enumValue(feed.state, ['idle', 'scraping', 'downloading']),
    reviewOnly: held,
    autoDownload: !held,
    filterMode: held ? 'held' : title ? 'title' : 'custom',
    titleFilter: title,
    intervalMinutes: safeNumber(feed.scan_interval),
    olderThanDays: safeNumber(feed.dont_older_than),
    seeding: safeNumber(feed.torrent_seeding, 1, 3),
    lastChecked: safeDate(feed.last_checked),
  };
}

async function privateKey(directory, username) {
  if (!validUsername(username)) fail('INVALID_INPUT');
  try {
    const filename = join(directory, `${username}.json`);
    const info = await lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) fail('PROVIDER_AUTH');
    const { apiKey } = JSON.parse(await readFile(filename, 'utf8'));
    if (typeof apiKey !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(apiKey))
      fail('PROVIDER_AUTH');
    return apiKey;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof TorboxRssError) throw error;
    fail('PROVIDER_AUTH');
  }
}

async function boundedJson(response, maxBytes) {
  if (
    response.redirected ||
    !response.body?.getReader ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel().catch(() => {});
    fail('PROVIDER_RESPONSE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) fail('PROVIDER_RESPONSE');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof TorboxRssError) throw error;
    fail('PROVIDER_RESPONSE');
  } finally {
    reader.releaseLock();
  }
}

function selectedUrl(value) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https:\/\//i.test(value) ||
    /[^\x20-\x7e\x80-\uffff]|\s/.test(value)
  )
    fail('INVALID_INPUT');
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('INVALID_INPUT');
  }
  const host = url.hostname.replace(/\.$/, '').toLowerCase();
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.port ||
    isIP(host.replace(/^\[|\]$/g, '')) ||
    !host.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal|home|test|invalid|onion)$/.test(host)
  )
    fail('INVALID_INPUT');
  return url.href;
}

function inputSettings(input, adding = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_INPUT');
  const allowed = [
    'name',
    'type',
    'intervalMinutes',
    'olderThanDays',
    'titleFilter',
    'autoDownload',
    ...(adding ? ['url'] : []),
  ];
  if (Object.keys(input).some((key) => !allowed.includes(key))) fail('INVALID_INPUT');
  const result = {};
  if (adding) result.url = selectedUrl(input.url);
  if (adding || Object.hasOwn(input, 'name')) {
    if (
      typeof input.name !== 'string' ||
      input.name.length > 120 ||
      !input.name.trim() ||
      displayText(input.name) !== input.name.trim()
    )
      fail('INVALID_INPUT');
    result.name = input.name.trim();
  }
  if (adding || Object.hasOwn(input, 'type')) {
    if (!TYPES.includes(input.type)) fail('INVALID_INPUT');
    result.type = input.type;
  }
  for (const [name, min, max, defaultValue] of [
    ['intervalMinutes', 10, 1440, 60],
    ['olderThanDays', 1, 30, 7],
  ]) {
    if (adding || Object.hasOwn(input, name)) {
      const value = input[name] ?? (adding ? defaultValue : null);
      if (safeNumber(value, min, max) === null) fail('INVALID_INPUT');
      result[name] = value;
    }
  }
  if (Object.hasOwn(input, 'autoDownload')) {
    if (typeof input.autoDownload !== 'boolean') fail('INVALID_INPUT');
    result.autoDownload = input.autoDownload;
  } else if (adding) result.autoDownload = false;
  if (Object.hasOwn(input, 'titleFilter'))
    result.titleFilter = input.titleFilter === '' ? null : titleValue(input.titleFilter);
  if (adding && result.autoDownload && !result.titleFilter) fail('TITLE_REQUIRED');
  return result;
}

/** Fixed-origin RSS adapter. Caller must enforce website authentication, owner role and CSRF. */
export function createTorboxRssManager({
  directory,
  fetchImpl = providerFetch,
  now = Date.now,
  maxResponseBytes = 2 * 1024 * 1024,
}) {
  const accounts = new Map();
  function account(username) {
    if (!validUsername(username)) fail('INVALID_INPUT');
    const time = now();
    for (const [key, state] of accounts)
      if (!state.busy && time - state.lastUsed > 300_000) accounts.delete(key);
    if (!accounts.has(username)) {
      if (accounts.size >= 100) fail('RATE_LIMITED');
      accounts.set(username, { window: time, count: 0, busy: false, lastUsed: time, cached: null });
    }
    const state = accounts.get(username);
    state.lastUsed = time;
    return state;
  }
  async function run(username, task, { allowMissing = false } = {}) {
    const state = account(username);
    if (state.busy) fail('BUSY');
    state.busy = true;
    try {
      const apiKey = await privateKey(directory, username);
      if (!apiKey) {
        if (allowMissing) return { connected: false, rssAvailable: false, feeds: [] };
        fail('NOT_CONNECTED');
      }
      const request = async (path, body) => {
        if (now() - state.window >= 60_000) {
          state.window = now();
          state.count = 0;
        }
        if (state.count >= 30) fail('RATE_LIMITED');
        state.count++;
        try {
          const response = await fetchImpl(TORBOX_API_BASE_URL + path, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: 'application/json',
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            redirect: 'error',
            signal: AbortSignal.timeout(12_000),
          });
          const data = await boundedJson(response, maxResponseBytes);
          if (!response.ok || data?.success !== true) {
            const codes = {
              PLAN_RESTRICTED_FEATURE: 'PLAN_REQUIRED',
              DUPLICATE_ITEM: 'DUPLICATE',
              BOZO_RSS_FEED: 'FEED_REJECTED',
              BAD_TOKEN: 'PROVIDER_AUTH',
              NO_AUTH: 'PROVIDER_AUTH',
              AUTH_ERROR: 'PROVIDER_AUTH',
            };
            fail(
              codes[data?.error] ||
                (response.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE'),
            );
          }
          return data.data;
        } catch (error) {
          if (error instanceof TorboxRssError) throw error;
          fail('PROVIDER_UNAVAILABLE');
        }
      };
      return await task(request, state);
    } finally {
      state.busy = false;
    }
  }
  async function feeds(request) {
    const value = await request('rss/getfeeds');
    if (
      !Array.isArray(value) ||
      value.length > 1000 ||
      value.some((feed) => !feed || typeof feed !== 'object')
    )
      fail('PROVIDER_RESPONSE');
    return value;
  }
  async function owned(request, id) {
    const all = await feeds(request);
    const feed = all.find((value) => {
      try {
        return feedId(value.id, 'PROVIDER_RESPONSE') === id;
      } catch {
        return false;
      }
    });
    if (!feed) fail('NOT_FOUND');
    return feed;
  }
  function merged(feed, input) {
    const name = input.name ?? feed.name;
    const type = input.type ?? feed.type;
    const interval = input.intervalMinutes ?? feed.scan_interval;
    let days = input.olderThanDays ?? feed.dont_older_than;
    const seeding = feed.torrent_seeding ?? 1;
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > 120 ||
      !TYPES.includes(type) ||
      safeNumber(interval, 10, 10080) === null ||
      safeNumber(days, 0, 36500) === null ||
      safeNumber(seeding, 1, 3) === null ||
      typeof feed.do_regex !== 'string' ||
      feed.do_regex.length > 2000 ||
      (feed.dont_regex != null &&
        (typeof feed.dont_regex !== 'string' || feed.dont_regex.length > 2000))
    )
      fail('PROVIDER_RESPONSE');
    let include = feed.do_regex;
    if (Object.hasOwn(input, 'autoDownload') || Object.hasOwn(input, 'titleFilter')) {
      const title = Object.hasOwn(input, 'titleFilter')
        ? input.titleFilter
        : filterTitle(feed.do_regex);
      const enabled = input.autoDownload ?? !heldFilter(feed.do_regex);
      if (enabled && !title) fail('TITLE_REQUIRED');
      include = (enabled ? '' : HOLD) + (title ? titleRegex(title) : '');
      if (enabled && (days < 1 || days > 30)) days = 7;
    }
    return {
      rss_feed_id: feedId(feed.id, 'PROVIDER_RESPONSE'),
      name,
      do_regex: include,
      dont_regex: feed.dont_regex ?? '',
      dont_older_than: days,
      scan_interval: interval,
      pass_check: false,
      rss_type: type,
      torrent_seeding: seeding,
    };
  }
  return {
    list(username) {
      return run(
        username,
        async (request, state) => {
          if (state.cached && state.cached.until > now())
            return structuredClone(state.cached.value);
          const user = await request('user/me?settings=true');
          if (!user || typeof user !== 'object') fail('PROVIDER_RESPONSE');
          const all = user.plan === 2 ? await feeds(request) : [];
          const value = {
            connected: true,
            plan: TORBOX_PLAN_NAMES[user.plan] || 'Unknown',
            rssAvailable: user.plan === 2,
            checkedAt: new Date(now()).toISOString(),
            feeds: all.slice(0, 100).map(summarizeFeed),
            truncated: all.length > 100,
          };
          state.cached = { until: now() + 30_000, value };
          return structuredClone(value);
        },
        { allowMissing: true },
      );
    },
    items(username, value) {
      const id = feedId(value);
      return run(username, async (request) => {
        await owned(request, id);
        const items = await request(`rss/getfeeditems?rss_feed_id=${id}`);
        if (!Array.isArray(items)) fail('PROVIDER_RESPONSE');
        return {
          feedId: String(id),
          truncated: items.length > 100,
          items: items.slice(0, 100).map((item) => ({
            id: String(feedId(item?.id, 'PROVIDER_RESPONSE')),
            name: displayText(item.name, 200),
            type: enumValue(item.type, TYPES),
            status: enumValue(item.status, ['new', 'ignored', 'error', 'downloaded']),
            createdAt: safeDate(item.created_at),
            downloaded: item.downloaded === true,
            ignored: item.ignored === true,
          })),
        };
      });
    },
    add(username, value) {
      const input = inputSettings(value, true);
      return run(username, async (request, state) => {
        const all = await feeds(request);
        if (
          all.some((feed) => {
            try {
              return selectedUrl(feed.url) === input.url;
            } catch {
              return false;
            }
          })
        )
          fail('DUPLICATE');
        state.cached = null;
        await request('rss/addrss', {
          url: input.url,
          name: input.name,
          do_regex:
            (input.autoDownload ? '' : HOLD) +
            (input.titleFilter ? titleRegex(input.titleFilter) : ''),
          dont_regex: '',
          dont_older_than: input.olderThanDays,
          scan_interval: input.intervalMinutes,
          pass_check: false,
          rss_type: input.type,
          torrent_seeding: 1,
        });
        return { ok: true };
      });
    },
    modify(username, value, settings) {
      const id = feedId(value);
      const input = inputSettings(settings);
      if (!Object.keys(input).length) fail('INVALID_INPUT');
      return run(username, async (request, state) => {
        const feed = await owned(request, id);
        const body = merged(feed, input);
        state.cached = null;
        await request('rss/modifyrss', body);
        return { ok: true };
      });
    },
    control(username, value, operation) {
      const id = feedId(value);
      if (!['pause', 'resume', 'refresh', 'hold'].includes(operation)) fail('INVALID_INPUT');
      return run(username, async (request, state) => {
        const feed = await owned(request, id);
        if (
          ['resume', 'refresh'].includes(operation) &&
          !heldFilter(feed.do_regex) &&
          !filterTitle(feed.do_regex)
        )
          fail('TITLE_REQUIRED');
        state.cached = null;
        if (operation === 'hold')
          await request('rss/modifyrss', merged(feed, { autoDownload: false }));
        else
          await request('rss/controlrss', {
            rss_feed_id: id,
            operation: operation === 'refresh' ? 'update' : operation,
          });
        return { ok: true };
      });
    },
  };
}

export function createTorboxReader({ directory, fetchImpl = providerFetch }) {
  const cache = new Map();
  return async function readAccountSummary(username) {
    if (!validUsername(username)) throw new Error('Invalid account.');
    const cachedEntry = cache.get(username);
    if (cachedEntry && cachedEntry.until > Date.now()) return cachedEntry.value;
    const value = (async () => {
      const filename = join(directory, `${username}.json`);
      let apiKey;
      try {
        const info = await lstat(filename);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
          throw new Error('Invalid configuration.');
        ({ apiKey } = JSON.parse(await readFile(filename, 'utf8')));
      } catch (error) {
        if (error.code === 'ENOENT') return { connected: false };
        throw error;
      }
      if (typeof apiKey !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(apiKey))
        throw new Error('Invalid configuration.');
      async function fetchTorboxData(path) {
        const response = await fetchImpl(TORBOX_API_BASE_URL + path, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(12_000),
        });
        if (!response.ok) throw new Error('TorBox unavailable.');
        const data = await response.json();
        if (data.success !== true) throw new Error('TorBox unavailable.');
        return data.data;
      }
      const user = await fetchTorboxData('user/me?settings=true');
      if (!user || typeof user !== 'object') throw new Error('TorBox unavailable.');
      const feeds = user.plan === 2 ? await fetchTorboxData('rss/getfeeds') : [];
      return summarizeTorboxAccount(user, feeds);
    })();
    // Coalesce in-flight requests and limit refreshes to once every 30 seconds.
    if (cache.size > 100) cache.clear();
    cache.set(username, { until: Date.now() + 30_000, value });
    return value;
  };
}
