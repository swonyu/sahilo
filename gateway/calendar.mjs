import { providerFetch } from './provider-policy.mjs';
// Release metadata only: no stream lookup, credentials, tracking, or playback changes.
const DAY = 86400000;
const HOUR = 3600000;
const REGIONS = new Set(['SA', 'US', 'GB', 'JP', 'WW']);
const MAX_BODY = 2 * 1024 * 1024;
const MAX_EVENTS = 280;
const text = (value, max = 180) => typeof value === 'string' ? value.replace(/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069<>]/g, '').trim().slice(0, max) : '';
const dateOnly = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value ? value : null;
const plusDays = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const validImdb = value => typeof value === 'string' && /^tt\d{5,12}$/.test(value) ? value : null;
const integer = (value, max = 100000) => Number.isInteger(value) && value >= 0 && value <= max ? value : null;
const score = value => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : 0;
const providerForEvent = event => event?.id?.startsWith('tvmaze-') ? 'tvmaze' : event?.id?.startsWith('cinemeta-') ? 'cinemeta' : null;
const retryDelay = (value, now) => {
  const seconds = typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(5 * 60_000, Math.max(1000, seconds)) : 60_000;
};
// A retained slice is usable for strictly less than one day after its own successful fetch.
const within = (at, now) => Number.isFinite(at) && now - at >= 0 && now - at < DAY;
const iso = ms => new Date(ms).toISOString();
const KIND_LIMITS = { anime: 50, movie: 50, episode: 180 };
const rankEvents = (a, b) => b.popularity - a.popularity || a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
const boundByKind = ranked => ['anime', 'movie', 'episode'].flatMap(kind => ranked.filter(event => event.kind === kind).slice(0, KIND_LIMITS[kind]));
const SOURCES = [{ id: 'tvmaze', label: 'TVmaze · CC BY-SA', attributionUrl: 'https://www.tvmaze.com/api' },
  { id: 'cinemeta', label: 'Cinemeta', attributionUrl: 'https://www.stremio.com/' }];

export function calendarOptions(query = {}, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const month = query.month ?? today.slice(0, 7);
  const region = query.region ?? 'SA';
  let timeZone = query.timeZone ?? 'UTC';
  if (typeof timeZone !== 'string' || timeZone.length > 80 || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone)) throw new Error('invalid_calendar_query');
  try { timeZone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone; }
  catch { throw new Error('invalid_calendar_query'); }
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !REGIONS.has(region)) throw new Error('invalid_calendar_query');
  const [year, m] = month.split('-').map(Number);
  const current = new Date(now);
  const distance = (year - current.getUTCFullYear()) * 12 + m - current.getUTCMonth() - 1;
  if (distance < -1 || distance > 3) throw new Error('calendar_month_out_of_range');
  const from = query.start ?? (month === today.slice(0, 7) ? today : `${month}-01`);
  if (!dateOnly(from) || !from.startsWith(`${month}-`)) throw new Error('invalid_calendar_query');
  const last = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
  return { month, region, timeZone, from, to: [plusDays(from, 6), last].sort()[0] };
}

export function tvEvent(episode, context = {}) {
  // Country schedules use `show`; the web schedule embeds the same object.
  const show = episode?.show || episode?._embedded?.show;
  if (!show || !Number.isSafeInteger(episode.id) || episode.id < 1 || !text(show.name) || !dateOnly(episode.airdate)) return null;
  const ambiguous = context.channel !== 'web' && show.webChannel && show.network;
  const channel = context.channel === 'web' ? show.webChannel : ambiguous ? null : show.webChannel || show.network;
  let clockMatches = false;
  if (typeof episode.airstamp === 'string' && Number.isFinite(Date.parse(episode.airstamp))) {
    try {
      if (channel?.country?.timezone) {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: channel.country.timezone,
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
          .formatToParts(new Date(episode.airstamp)).map(p => [p.type, p.value]));
        clockMatches = `${parts.year}-${parts.month}-${parts.day}` === episode.airdate && `${parts.hour}:${parts.minute}` === episode.airtime;
      } else clockMatches = episode.airstamp.slice(0, 10) === episode.airdate && episode.airstamp.slice(11, 16) === episode.airtime;
    } catch { clockMatches = false; }
  }
  // TVmaze supplies a synthetic timestamp when airtime is unknown. Never display it as a confirmed time.
  const timed = typeof episode.airtime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(episode.airtime) &&
    typeof episode.airstamp === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(episode.airstamp) && Number.isFinite(Date.parse(episode.airstamp)) && clockMatches;
  const imdb = validImdb(show.externals?.imdb);
  const isAnime = show.type === 'Animation' && show.language === 'Japanese';
  const region = /^[A-Z]{2}$/.test(channel?.country?.code || '') ? channel.country.code : null;
  // `global` is claimed only for a web channel that the worldwide web feed returned with no country at all.
  // A missing country anywhere else (country schedules, ambiguous channels, unparsable codes) stays unconfirmed.
  const scope = region ? 'market' : context.channel === 'web' && channel && !channel.country ? 'global' : 'unconfirmed';
  return {
    id: `tvmaze-${episode.id}`, title: text(show.name), kind: isAnime ? 'anime' : 'episode',
    date: episode.airdate, startsAt: timed ? new Date(episode.airstamp).toISOString() : null, precision: timed ? 'time' : 'date',
    releaseKind: ambiguous ? 'release' : context.channel === 'web' || show.webChannel ? 'streaming' : 'broadcast', provider: text(channel?.name, 80) || null,
    region, scope,
    season: integer(episode.season, 1000), episode: integer(episode.number),
    source: { name: 'TVmaze', url: `https://www.tvmaze.com/episodes/${episode.id}` },
    detailsHref: imdb ? `#/detail/series/${imdb}` : null, popularity: score(show.weight),
  };
}

export function movieEvent(meta) {
  const id = validImdb(meta?.id || meta?.imdb_id);
  const date = typeof meta?.released === 'string' ? dateOnly(meta.released.slice(0, 10)) : null;
  if (!id || meta.type !== 'movie' || !text(meta.name) || !date) return null;
  // Cinemeta does not establish territory, theatrical/digital type or a real clock time.
  return { id: `cinemeta-${id}`, title: text(meta.name), kind: 'movie', date, startsAt: null, precision: 'date',
    releaseKind: 'release', provider: null, region: null, scope: 'unconfirmed', season: null, episode: null,
    source: { name: 'IMDb via Cinemeta', url: `https://www.imdb.com/title/${id}/` }, detailsHref: `#/detail/movie/${id}`,
    popularity: score(meta.popularity) };
}

export function selectEvents(events, options) {
  const seen = new Set();
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: options.timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
  const relevant = events.filter(event => {
    if (!event || seen.has(event.id)) return false;
    let day = event.date;
    if (event.precision === 'time' && event.startsAt) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(event.startsAt)).map(part => [part.type, part.value]));
      day = `${parts.year}-${parts.month}-${parts.day}`;
    }
    // Neighboring source dates are fetched for midnight releases, but only actual visible dates
    // may consume the result caps. Date-only announcements never shift with the viewer's zone.
    const from = options.visibleFrom || options.from;
    const to = options.visibleTo || options.to;
    const inRange = event.kind === 'movie' ? day.startsWith(`${options.month}-`) : day >= from && day <= to;
    if (!inRange) return false;
    seen.add(event.id); return true;
  });
  // Provider popularity is not Streamio-user activity. Reserve space for each kind.
  const selected = boundByKind(relevant.sort(rankEvents));
  return selected.slice(0, MAX_EVENTS).sort((a, b) => a.date.localeCompare(b.date) || (a.startsAt || '').localeCompare(b.startsAt || '') || b.popularity - a.popularity || a.id.localeCompare(b.id));
}

function allowedRequest(url) {
  if (url.username || url.password || url.hash) return false;
  if (url.origin === 'https://api.tvmaze.com') return url.pathname === '/schedule' || url.pathname === '/schedule/web';
  if (url.origin === 'https://cinemeta-catalogs.strem.io') return /^\/top\/catalog\/movie\/top(?:\/skip=(100|200))?\.json$/.test(url.pathname) && !url.search;
  return url.origin === 'https://v3-cinemeta.strem.io' && /^\/catalog\/movie\/top(?:\/skip=(100|200))?\.json$/.test(url.pathname) && !url.search;
}

export function createReleaseCalendar({ fetchImpl = providerFetch, now = () => Date.now(), timeoutMs = 7000, cinemetaEnabled = false,
  minIntervalMs = 550, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  logger = event => console.info(JSON.stringify(event)) } = {}) {
  // One shared refresh at a time across accounts; bounded normalized caches, never whole upstream bodies.
  const cache = new Map();
  let refreshing = null;
  let nextRequestAt = 0;
  const providerCooldowns = new Map();
  const cachePut = (key, value) => {
    cache.delete(key); cache.set(key, value);
    while (cache.size > 8) cache.delete(cache.keys().next().value);
  };
  // A cache entry remembers the last good normalized rows for each exact request slice
  // (one provider feed, country/web channel and source date, or one Cinemeta page) with that slice's
  // own fetch time. The public value is derived from those slices, so a slice that succeeded
  // (even with an empty list) always replaces its old rows and only failed slices fall back, for < 24 h.
  function recompose(entry, nowMs) {
    for (const [id, slice] of entry.slices) if (!within(slice.at, nowMs)) entry.slices.delete(id);
    const live = [...entry.slices];
    const fresh = live.filter(([id]) => entry.freshIds.has(id)), retained = live.filter(([id]) => !entry.freshIds.has(id));
    const rows = [], owners = new WeakMap();
    // A fresh record suppresses the old id even when its revised date falls outside this window.
    const refreshedIds = new Set(fresh.flatMap(([, slice]) => slice.events.map(event => event.id)));
    // Fresh rows come first so selectEvents keeps them over an older duplicate id.
    for (const [id, slice] of [...fresh, ...retained]) {
      const stale = !entry.freshIds.has(id), fetchedAt = iso(slice.at);
      for (const event of slice.events) {
        if (stale && refreshedIds.has(event.id)) continue;
        const row = { ...event, fetchedAt, stale };
        owners.set(row, id); rows.push(row);
      }
    }
    const events = selectEvents(rows, entry.selection);
    // Retain only last selected rows (at most 280 per key), with tiny headers for empty/successful
    // slices. Unshown old candidates must not reappear during an outage. Temporary normalization
    // remains bounded by 1200 items/request and the existing 2 MiB response ceiling.
    const selectedIds = new Set(events.map(event => event.id));
    const winners = new Map(events.map(event => [event.id, owners.get(event)]));
    for (const [id, slice] of live) entry.slices.set(id, { ...slice,
      events: slice.events.filter(event => selectedIds.has(event.id) && winners.get(event.id) === id) });
    const stamps = live.map(([, slice]) => slice.at);
    const sources = SOURCES.map(source => {
      const own = live.filter(([id]) => id.startsWith(`${source.id}:`)).map(([, slice]) => slice.at);
      const retainedStamps = events.filter(event => event.stale && providerForEvent(event) === source.id).map(event => Date.parse(event.fetchedAt));
      return { ...source, status: entry.status[source.id], pending: source.id === 'cinemeta' && !cinemetaEnabled,
        fetchedAt: own.length ? iso(Math.max(...own)) : null,
        retainedFetchedAt: retainedStamps.length ? iso(Math.min(...retainedStamps)) : null, stale: retainedStamps.length > 0 };
    });
    entry.pruneAt = stamps.length ? Math.min(...stamps) + DAY : null;
    // fetchedAt: newest successful provider request behind these rows (null if none survives).
    // checkedAt: when the gateway last attempted a refresh. nextRefreshAt: earliest on-demand refresh; there is no background job.
    entry.value = { events, sources, fetchedAt: stamps.length ? iso(Math.max(...stamps)) : null, checkedAt: iso(entry.checkedAt),
      nextRefreshAt: iso(entry.expires), stale: !fresh.length && events.length > 0, coverage: entry.coverage };
  }
  // Serving a cached entry never returns rows past their own 24 h retention.
  const present = entry => {
    const stamp = now();
    if (entry.pruneAt !== null && stamp >= entry.pruneAt) recompose(entry, stamp);
    return entry.value;
  };
  async function loadJSON(url, signal, provider) {
    if (!allowedRequest(url)) throw new Error('calendar_origin_rejected');
    const wait = Math.max(0, nextRequestAt - now());
    nextRequestAt = Math.max(now(), nextRequestAt) + minIntervalMs;
    if (wait) await sleep(wait);
    if (signal.aborted) throw new Error('calendar_timeout');
    if ((providerCooldowns.get(provider) || 0) > now()) throw new Error('calendar_cooling_down');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    let reader;
    try {
      let response;
      for (let redirects = 0; redirects <= 1; redirects++) {
        response = await fetchImpl(url.href, { redirect: 'manual', credentials: 'omit', signal: controller.signal,
          headers: { Accept: 'application/json', 'User-Agent': 'StreamioCalendar/1.0 (release metadata; TVmaze attribution in application)' } });
        reader = response.body?.getReader();
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const target = new URL(response.headers.get('location') || '', url);
        if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); reader = null; }
        if (redirects === 1 || url.origin !== 'https://v3-cinemeta.strem.io' || target.origin !== 'https://cinemeta-catalogs.strem.io' || !allowedRequest(target)) throw new Error('calendar_redirect_rejected');
        url = target;
      }
      if (!response.ok) {
        const error = new Error(response.status === 429 ? 'calendar_rate_limited' : 'calendar_provider_unavailable');
        if (response.status === 429) error.retryAfterMs = retryDelay(response.headers.get('retry-after'), now());
        throw error;
      }
      if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) throw new Error('calendar_invalid_type');
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY)) throw new Error('calendar_body_limit');
      if (!reader) throw new Error('calendar_empty_body');
      const chunks = []; let size = 0;
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength; if (size > MAX_BODY) throw new Error('calendar_body_limit');
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } finally {
      if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      controller.abort(); clearTimeout(timer); signal.removeEventListener('abort', abort);
    }
  }
  async function refresh(options, key, previous) {
    const started = now(); const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    const tally = { tvmaze: { ok: 0, failed: 0 }, cinemeta: { ok: 0, failed: 0 } };
    const requests = []; const fetched = new Map();
    // A timed release can fall on the adjacent source date in the viewer's zone. Every window is padded by
    // one source date at both ends (not only at month edges); the client then keeps only the displayed coverage.
    const scheduleFrom = plusDays(options.from, -1);
    const scheduleTo = plusDays(options.to, 1);
    for (let day = scheduleFrom; day <= scheduleTo; day = plusDays(day, 1)) {
      requests.push({ source: 'tvmaze', channel: 'web', slice: `tvmaze:web:${day}`, url: `https://api.tvmaze.com/schedule/web?country=&date=${day}` });
      // Japanese TV schedule complements web channels for anime; local listings preserve their original market.
      for (const country of new Set(['JP', ...(options.region === 'WW' ? [] : [options.region])]))
        requests.push({ source: 'tvmaze', slice: `tvmaze:${country}:${day}`, url: `https://api.tvmaze.com/schedule?country=${country}&date=${day}` });
    }
    if (cinemetaEnabled)
      for (const suffix of ['', '/skip=100', '/skip=200']) requests.push({ source: 'cinemeta', slice: `cinemeta:top${suffix}`, url: `https://v3-cinemeta.strem.io/catalog/movie/top${suffix}.json` });
    let index = 0;
    const worker = async () => {
      while (index < requests.length) {
        const request = requests[index++];
        if (controller.signal.aborted) { tally[request.source].failed++; continue; }
        if ((providerCooldowns.get(request.source) || 0) > now()) { tally[request.source].failed++; continue; }
        try {
          const data = await loadJSON(new URL(request.url), controller.signal, request.source);
          const list = request.source === 'tvmaze' ? data : data?.metas;
          if (!Array.isArray(list)) throw new Error('calendar_invalid_response');
          // Bound normalization even if an upstream response is within its byte limit.
          const events = new Map();
          for (const item of list.slice(0, 1200)) {
            const event = request.source === 'tvmaze' ? tvEvent(item, request) : movieEvent(item);
            if (event && !events.has(event.id)) events.set(event.id, event);
          }
          // An empty successful response is real data: it replaces any earlier rows for this slice.
          fetched.set(request.slice, { at: now(), events: [...events.values()] });
          tally[request.source].ok++;
        } catch (error) {
          tally[request.source].failed++;
          if (error.message === 'calendar_rate_limited')
            providerCooldowns.set(request.source, now() + (error.retryAfterMs || 60_000));
        }
      }
    };
    try {
      await Promise.all([worker(), worker()]);
      const checkedAt = now();
      // Replace every slice that succeeded; fall back only for failed slices, keeping each one's ORIGINAL
      // fetch time (repeated failures never rejuvenate it) and dropping it once it is a day old.
      const slices = new Map();
      for (const request of requests) {
        const prior = previous?.slices.get(request.slice);
        const kept = fetched.get(request.slice) || (prior && within(prior.at, checkedAt) ? prior : null);
        if (kept) slices.set(request.slice, kept);
      }
      const status = Object.fromEntries(Object.entries(tally).map(([id, state]) => [id, state.ok ? (state.failed ? 'partial' : 'ok') : 'unavailable']));
      const clean = Object.values(tally).every(state => !state.failed) && Object.values(tally).some(state => state.ok);
      const entry = { slices, freshIds: new Set(fetched.keys()), status, checkedAt, expires: checkedAt + (clean ? HOUR : 5 * 60000),
        selection: { ...options, from: scheduleFrom, to: scheduleTo, visibleFrom: options.from, visibleTo: options.to },
        coverage: { from: options.from, to: options.to, note: 'episode-week-and-movie-month' }, value: null, pruneAt: null };
      recompose(entry, checkedAt); cachePut(key, entry);
      return entry.value;
    } finally {
      clearTimeout(timer); controller.abort();
      logger({ event: 'calendar_refresh', outcome: Object.values(tally).every(t => !t.failed) ? 'ok' : 'partial', latencyMs: now() - started,
        providerRequests: requests.length, successfulRequests: Object.values(tally).reduce((n, t) => n + t.ok, 0) });
    }
  }
  return { async releases(query) {
    const options = calendarOptions(query, now());
    const key = `${options.month}:${options.region}:${options.from}:${options.timeZone}`;
    const previous = cache.get(key);
    if (previous && previous.expires > now()) return present(previous);
    if (refreshing) {
      if (refreshing.key === key) return refreshing.promise;
      // Busy: serve the previous snapshot only while some of it is under a day old, with expired rows pruned.
      const value = previous ? present(previous) : null;
      if (value && value.fetchedAt !== null) return { ...value, stale: true, events: value.events.map(event => ({ ...event, stale: true })) };
      const error = new Error('calendar_busy'); error.status = 503; throw error;
    }
    const promise = refresh(options, key, previous).finally(() => { refreshing = null; });
    refreshing = { key, promise }; return promise;
  } };
}

export function mountCalendar(app, { requireAuth, calendar = createReleaseCalendar() }) {
  app.get('/api/calendar/releases', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (Object.keys(req.query).some(key => !['month', 'region', 'start', 'timeZone'].includes(key))) return res.status(400).json({ error: 'invalid_calendar_query' });
    try { res.json(await calendar.releases(req.query)); }
    catch (error) {
      const status = /invalid_calendar_query|calendar_month_out_of_range/.test(error.message) ? 400 : 503;
      if (status === 503) res.setHeader('Retry-After', '30');
      res.status(status).json({ error: status === 400 ? error.message : 'calendar_temporarily_unavailable' });
    }
  });
}
