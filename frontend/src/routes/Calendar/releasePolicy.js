const REGIONS = ['SA', 'US', 'GB', 'JP', 'WW'];
const KINDS = ['movie', 'anime', 'episode'];
const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
const validMonth = (value) => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0, 4)) >= 1900 && Number(value.slice(0, 4)) <= 2100;
const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const shiftMonth = (month, delta) => {
    const date = new Date(`${month}-01T12:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + delta);
    return date.toISOString().slice(0, 7);
};
// The gateway validates months against its UTC calendar month (previous month through three ahead).
// Use the same UTC bounds here so a month offered in the picker is never rejected, while "today" stays the
// viewer's local date: the local month is always within one month of the UTC month, hence inside these bounds.
const monthBounds = (now = new Date()) => {
    const current = now.toISOString().slice(0, 7);
    return { min: shiftMonth(current, -1), max: shiftMonth(current, 3) };
};
const monthDays = (month) => {
    if (!validMonth(month)) return [];
    const first = new Date(`${month}-01T12:00:00Z`);
    const count = new Date(first.getUTCFullYear(), first.getUTCMonth() + 1, 0).getDate();
    return [...Array(first.getUTCDay()).fill(null), ...Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`)];
};
const safeSourceHref = (value) => {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
            ['www.tvmaze.com', 'tvmaze.com', 'www.imdb.com', 'imdb.com', 'www.stremio.com', 'stremio.com'].includes(url.hostname) ? url.href : null;
    } catch { return null; }
};
const safeDetailsHref = (value) => typeof value === 'string' && /^#\/detail\/(movie|series)\/tt\d+$/.test(value) ? value : null;
const boundedText = (value, max = 300) => typeof value === 'string' ? value.slice(0, max) : '';
const MAX_STALE_AGE = 24 * 60 * 60 * 1000;
// Tolerated device/server clock difference before a timestamp counts as "from the future".
const FUTURE_SKEW = 5 * 60 * 1000;
const stampMs = (stamp) => {
    const time = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
    return Number.isFinite(time) ? time : null;
};
const isoOrNull = (stamp) => stampMs(stamp) === null ? null : stamp;
const retainable = (stamp, now) => {
    const time = stampMs(stamp);
    return time !== null && time <= now + FUTURE_SKEW && now - time < MAX_STALE_AGE;
};
const normalizeReleaseResponse = (value) => {
    if (!value || !Array.isArray(value.events) || value.events.length > 1500 || !Array.isArray(value.sources) || value.sources.length > 20) throw new Error('invalid_calendar');
    const seen = new Set();
    const events = value.events.flatMap((event) => {
        if (!event || !KINDS.includes(event.kind) || !validDate(event.date) || typeof event.id !== 'string' || !event.id || event.id.length > 200 || typeof event.title !== 'string' || !event.title.trim() || seen.has(event.id)) return [];
        seen.add(event.id);
        const knownTime = event.precision === 'time' && typeof event.startsAt === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(event.startsAt) && Number.isFinite(Date.parse(event.startsAt));
        const region = boundedText(event.region, 20) || null;
        return [{ ...event, id: event.id.slice(0, 200), title: boundedText(event.title), provider: boundedText(event.provider), region,
            // `global` survives only without a country and only when the gateway said the worldwide web feed supplied it.
            scope: region ? 'market' : event.scope === 'global' ? 'global' : 'unconfirmed',
            stale: event.stale === true, fetchedAt: isoOrNull(event.fetchedAt),
            precision: knownTime ? 'time' : 'date', startsAt: knownTime ? event.startsAt : null,
            source: { name: boundedText(event.source?.name, 100), url: safeSourceHref(event.source?.url) }, detailsHref: safeDetailsHref(event.detailsHref),
            season: Number.isInteger(event.season) && event.season >= 0 ? event.season : null,
            episode: Number.isInteger(event.episode) && event.episode >= 0 ? event.episode : null,
        }];
    });
    events.sort((a, b) => a.date.localeCompare(b.date) || (a.startsAt || '').localeCompare(b.startsAt || '') || a.title.localeCompare(b.title));
    return { events, sources: value.sources.map((source) => ({ id: boundedText(source.id, 100), label: boundedText(source.label, 150),
        status: ['ok', 'partial', 'unavailable'].includes(source.status) ? source.status : 'unavailable',
        pending: source.pending === true,
        stale: source.stale === true,
        fetchedAt: Number.isFinite(Date.parse(source.fetchedAt)) ? source.fetchedAt : null,
        retainedFetchedAt: Number.isFinite(Date.parse(source.retainedFetchedAt)) ? source.retainedFetchedAt : null,
        attributionUrl: safeSourceHref(source.attributionUrl) })),
    fetchedAt: isoOrNull(value.fetchedAt), checkedAt: isoOrNull(value.checkedAt), nextRefreshAt: isoOrNull(value.nextRefreshAt), stale: value.stale === true,
    coverage: { from: validDate(value.coverage?.from) ? value.coverage.from : null, to: validDate(value.coverage?.to) ? value.coverage.to : null, note: boundedText(value.coverage?.note, 1200) } };
};
const eventDay = (event) => event.precision === 'time' && event.startsAt ? localDate(new Date(event.startsAt)) : event.date;
const viewerTimeZone = () => {
    try { return new Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
};
// Exact timestamps render in the viewer's device zone (with its abbreviation); announced dates are plain calendar dates.
const eventDateLabel = (event, language, timeZone) => event.precision === 'time' && event.startsAt
    ? new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', ...(timeZone ? { timeZone } : {}) }).format(new Date(event.startsAt))
    : new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${event.date}T12:00:00Z`));
const stampLabel = (stamp, language, timeZone) => stampMs(stamp) === null ? ''
    : new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(new Date(stamp));
const displayDate = (date, language, options = { dateStyle: 'long' }) => new Intl.DateTimeFormat(language, { ...options, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
const filteredEvents = (events, kind, day = '') => events.filter((event) => (kind === 'all' || event.kind === kind) && (!day || eventDay(event) === day));
// Date label from calendar days only: Today / Upcoming / Past. It never says Released or Live; a clock time is not
// compared. Date-only events use their announced date, timed events the viewer-local day of their timestamp.
const eventDateStatus = (event, now = Date.now()) => {
    const day = eventDay(event);
    const today = localDate(new Date(now));
    return day === today ? 'today' : day > today ? 'upcoming' : 'past';
};
// Which schedule the date comes from. A country-less event is global only when the gateway marked it so
// from the worldwide web feed; a missing country alone is never read as worldwide.
const marketScope = (event, selectedRegion) => event.region
    ? (selectedRegion !== 'WW' && event.region === selectedRegion ? 'selected' : 'original')
    : event.scope === 'global' ? 'global' : 'unconfirmed';
// Movies are month-scoped. Episodes and anime are shown only inside the loaded window, judged by the displayed
// (device-local for timed, announced for date-only) day; padded source dates outside it are not shown.
const inCoverage = (event, coverage, month) => {
    const day = eventDay(event);
    if (event.kind === 'movie' || !coverage?.from || !coverage?.to) return day.startsWith(`${month}-`);
    return day >= coverage.from && day <= coverage.to;
};
const eventStamp = (event, data) => {
    if (event.fetchedAt) return event.fetchedAt;
    const source = data.sources.find((item) => event.id.startsWith(`${item.id}-`));
    return (source?.stale && (source.retainedFetchedAt || source.fetchedAt)) || data.fetchedAt;
};
// Drop what has expired without discarding fresh rows: the whole snapshot goes only when its newest fetch is
// invalid, from the future or over a day old; otherwise each event expires by its own source fetch time.
const pruneSnapshot = (data, now = Date.now()) => {
    if (!data) return null;
    if (!retainable(data.fetchedAt, now)) {
        // A cold outage can still report which providers failed and when a retry is possible.
        // This carries status only, never readable events or fallback data.
        return data.fetchedAt === null && data.events.length === 0 && retainable(data.checkedAt, now) &&
            data.sources.length > 0 && data.sources.every((source) => source.status === 'unavailable')
            ? { ...data, statusOnly: true } : null;
    }
    let changed = false;
    const events = data.events.filter((event) => {
        const keep = retainable(eventStamp(event, data), now);
        if (!keep) changed = true;
        return keep;
    });
    const sources = data.sources.map((source) => {
        const retained = events.filter((event) => event.stale && event.id.startsWith(`${source.id}-`))
            .map((event) => eventStamp(event, data)).filter((stamp) => retainable(stamp, now));
        if (retained.length) {
            const oldest = retained.reduce((a, b) => Date.parse(a) < Date.parse(b) ? a : b);
            if (source.stale && source.retainedFetchedAt === oldest) return source;
            changed = true;
            return { ...source, stale: true, retainedFetchedAt: oldest };
        }
        if (!source.stale || retainable(source.retainedFetchedAt || source.fetchedAt, now)) return source;
        changed = true;
        return { ...source, stale: false, retainedFetchedAt: null };
    });
    return changed ? { ...data, events, sources } : data;
};
const markStale = (data) => ({ ...data, stale: true,
    events: data.events.map((event) => event.stale ? event : { ...event, stale: true, fetchedAt: eventStamp(event, data) }) });
// After a failed or timed-out refresh keep only still-valid data, and say it is older.
const degradeSnapshot = (data, now = Date.now()) => {
    const pruned = pruneSnapshot(data, now);
    return pruned && !pruned.statusOnly ? markStale(pruned) : null;
};
module.exports = { REGIONS, KINDS, MAX_STALE_AGE, FUTURE_SKEW, validDate, validMonth, localDate, shiftMonth, monthBounds, monthDays, safeSourceHref, safeDetailsHref, normalizeReleaseResponse, eventDay, eventDateLabel, stampLabel, viewerTimeZone, displayDate, filteredEvents, eventDateStatus, marketScope, inCoverage, pruneSnapshot, degradeSnapshot };
