const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../src/routes/Calendar/releasePolicy');
const { releaseCopy } = require('../src/routes/Calendar/releaseCopy');
const event = (extra = {}) => ({ id: 'one', title: 'A release', kind: 'movie', date: '2026-11-10', precision: 'date', startsAt: '2026-11-10T00:00:00Z', source: { name: 'Cinemeta', url: 'https://www.imdb.com/title/tt123/' }, detailsHref: '#/detail/movie/tt123', ...extra });
const payload = events => ({ events, sources: [{ id: 'tvmaze', label: 'TVmaze', status: 'partial', attributionUrl: 'https://www.tvmaze.com/api' }], fetchedAt: '2026-11-10T12:00:00Z', stale: false, coverage: { from: '2026-11-10', to: '2026-11-16', note: 'episode-week-and-movie-month' } });
test('calendar validates real dates, leap months and bounded month controls', () => {
    assert.equal(p.validDate('2026-02-30'), false); assert.equal(p.validDate('2024-02-29'), true);
    assert.equal(p.monthDays('2024-02').filter(Boolean).length, 29);
    assert.equal(p.monthDays('2026-02').filter(Boolean).length, 28);
    assert.deepEqual(p.monthBounds(new Date('2026-12-31T23:59:00Z')), { min: '2026-11', max: '2027-03' });
    assert.equal(p.shiftMonth('2026-12', 1), '2027-01'); assert.deepEqual(p.monthDays('not-a-month'), []);
});
test('date-only releases never acquire fabricated midnight; only explicit timestamp precision is timed', () => {
    const data = p.normalizeReleaseResponse(payload([event(), event({ id: 'timed', kind: 'episode', precision: 'time', startsAt: '2026-11-10T20:00:00+03:00' }), event({ id: 'bad-time', precision: 'time', startsAt: '2026-11-10T20:00:00' })]));
    assert.equal(data.events.find(e => e.id === 'one').startsAt, null);
    assert.equal(data.events.find(e => e.id === 'bad-time').precision, 'date');
    assert.equal(data.events.find(e => e.id === 'timed').precision, 'time');
    assert.equal(data.events[0].provider, ''); assert.equal(data.events[0].region, null);
});
test('timed events cross the local day/month; date-only events retain their announced date', () => {
    const previous = process.env.TZ; process.env.TZ = 'Asia/Riyadh';
    try {
        const timed = event({ kind: 'anime', precision: 'time', startsAt: '2026-11-30T16:30:00Z', date: '2026-12-01' });
        assert.equal(p.eventDay(timed), '2026-11-30');
        assert.ok(p.eventDay(timed).startsWith('2026-11'), 'a padded December source date remains visible in the user’s November calendar');
        assert.equal(p.eventDay(event({ date: '2026-12-01' })), '2026-12-01');
        assert.match(p.eventDateLabel(event({ date: '2026-12-01', precision: 'date' }), 'en'), /Dec 1, 2026/);
        assert.doesNotMatch(p.eventDateLabel(event(), 'en'), /12:00|00:00/);
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test('only verified metadata detail routes and official HTTPS sources become links', () => {
    for (const href of ['#/player/movie/tt1', '/detail/movie/tt1', '#/detail/movie/tmdb:1', '#/detail/movie/tt1?play=1']) assert.equal(p.safeDetailsHref(href), null);
    for (const href of ['javascript:alert(1)', 'http://www.tvmaze.com/api', 'https://www.tvmaze.com.evil.test/api', 'https://user:secret@www.tvmaze.com/api', 'https://evil.test/title']) assert.equal(p.safeSourceHref(href), null);
    assert.equal(p.safeDetailsHref('#/detail/series/tt123'), '#/detail/series/tt123');
    const data = p.normalizeReleaseResponse(payload([event({ detailsHref: '#/player/anything', source: { name: 'Source', url: 'https://evil.test' } })]));
    assert.equal(data.events[0].detailsHref, null); assert.equal(data.events[0].source.url, null);
});
test('normalization deduplicates, rejects malformed events, bounds payloads and retains honest source/coverage state', () => {
    const data = p.normalizeReleaseResponse(payload([event(), event(), event({ id: 'bad', date: '2026-02-30' }), event({ id: 'blank', title: {} })]));
    assert.equal(data.events.length, 1); assert.equal(data.sources[0].status, 'partial'); assert.equal(data.coverage.to, '2026-11-16');
    assert.throws(() => p.normalizeReleaseResponse(payload(Array(1501).fill(event()))), /invalid_calendar/);
    assert.equal(p.filteredEvents(data.events, 'anime').length, 0);
});
test('normalization keeps provider-specific stale-source markers and Arabic disclosure copy', () => {
    const data = p.normalizeReleaseResponse({ ...payload([]), sources: [
        { id: 'tvmaze', label: 'TVmaze', status: 'unavailable', stale: true, attributionUrl: 'https://www.tvmaze.com/api' },
        { id: 'cinemeta', label: 'Cinemeta', status: 'ok', stale: false, attributionUrl: 'https://www.stremio.com/' },
    ] });
    assert.equal(data.sources[0].stale, true); assert.equal(data.sources[1].stale, false);
    assert.match(releaseCopy('en').sourceStale('Nov 10'), /older saved events from Nov 10/);
    assert.match(releaseCopy('ar').sourceStale('١٠ نوفمبر'), /[\u0600-\u06ff]/);
});
test('English and Arabic copy cover unknown time, original-market scope and partial movie coverage', () => {
    const en = releaseCopy('en'), ar = releaseCopy('AR-SA');
    assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort()); assert.equal(ar.direction, 'rtl');
    for (const key of ['noTime', 'originalMarket', 'unqueried', 'emptyMovies', 'coverageNote', 'partial', 'stale', 'scheduleNote', 'autoRefresh', 'refreshDue', 'checked']) assert.match(ar[key], /[\u0600-\u06ff]/);
    assert.match(en.originalMarket, /unconfirmed/); assert.match(en.coverageNote, /not a complete/); assert.match(en.disclaimer, /do not guarantee/);
});
test('date and scope labels are explicit, never claim Released/Live, and keep schedule apart from playable availability', () => {
    const en = releaseCopy('en'), ar = releaseCopy('ar');
    assert.deepEqual(en.dateStatus, { today: 'Today', upcoming: 'Upcoming', past: 'Past date' });
    assert.deepEqual(en.marketScopes, { selected: 'Selected market', original: 'Original market', global: 'Global schedule (availability unconfirmed)', unconfirmed: 'Market unconfirmed' });
    assert.deepEqual(Object.keys(ar.marketScopes), Object.keys(en.marketScopes)); assert.deepEqual(Object.keys(ar.dateStatus), Object.keys(en.dateStatus));
    for (const copy of [en, ar]) for (const value of [...Object.values(copy.dateStatus), ...Object.values(copy.marketScopes)]) assert.doesNotMatch(value, /\b(released|live)\b/i);
    assert.match(en.scheduleNote, /Playback availability is not confirmed/); assert.match(en.autoRefresh, /not live data/);
    assert.match(en.fetched('10:00'), /fetched 10:00/); assert.match(en.nextRefresh('11:00'), /no earlier than 11:00/);
    assert.match(en.eventStale('9:00'), /Older saved entry/); assert.match(ar.eventStale('9:00'), /[\u0600-\u06ff]/);
    assert.match(en.deviceZone('Asia/Riyadh'), /Asia\/Riyadh/);
});
test('normalization keeps market scope, per-event freshness and gateway timestamps, and rejects unsupported claims', () => {
    const data = p.normalizeReleaseResponse({ ...payload([
        event({ id: 'web', region: null, scope: 'global' }), event({ id: 'countryless', region: null }), event({ id: 'bogus', region: null, scope: 'worldwide' }),
        event({ id: 'regional', region: 'GB', scope: 'global' }), event({ id: 'old', stale: true, fetchedAt: '2026-11-09T10:00:00Z' }), event({ id: 'bad-stamp', fetchedAt: 'yesterday' }),
    ]), checkedAt: '2026-11-10T12:01:00Z', nextRefreshAt: 'soon' });
    const byId = Object.fromEntries(data.events.map((item) => [item.id, item]));
    assert.equal(byId.web.scope, 'global'); assert.equal(byId.countryless.scope, 'unconfirmed'); assert.equal(byId.bogus.scope, 'unconfirmed');
    assert.equal(byId.regional.scope, 'market', 'a country always makes the date a market date, never global');
    assert.equal(byId.old.stale, true); assert.equal(byId.old.fetchedAt, '2026-11-09T10:00:00Z');
    assert.equal(byId.web.stale, false); assert.equal(byId['bad-stamp'].fetchedAt, null);
    assert.equal(data.checkedAt, '2026-11-10T12:01:00Z'); assert.equal(data.nextRefreshAt, null);
});
test('market labels: selected, original, global only from a marked worldwide feed, and a missing country is unconfirmed', () => {
    assert.equal(p.marketScope({ region: 'SA', scope: 'market' }, 'SA'), 'selected');
    assert.equal(p.marketScope({ region: 'JP', scope: 'market' }, 'SA'), 'original');
    assert.equal(p.marketScope({ region: 'SA', scope: 'market' }, 'WW'), 'original', 'Worldwide is not a selectable market');
    assert.equal(p.marketScope({ region: null, scope: 'global' }, 'SA'), 'global');
    assert.equal(p.marketScope({ region: null, scope: 'unconfirmed' }, 'SA'), 'unconfirmed');
    assert.equal(p.marketScope({ region: null }, 'WW'), 'unconfirmed', 'selecting Worldwide or omitting a country never proves a global schedule');
});
test('Today/Upcoming/Past come from calendar days: date-only dates never shift, exact timestamps use the device zone', () => {
    const previous = process.env.TZ;
    const now = Date.parse('2026-11-13T21:30:00Z');
    const dateOnly = (date) => event({ date });
    const timed = event({ precision: 'time', startsAt: '2026-11-13T21:30:00Z', date: '2026-11-13' });
    try {
        // Riyadh is already on 14 November, Pago Pago still on 13 November, Kiritimati is on 14 November.
        for (const [zone, today, tomorrowOnly, yesterdayOnly, timedDay, timedStatus] of [
            ['Asia/Riyadh', '2026-11-14', 'today', 'past', '2026-11-14', 'today'],
            ['Pacific/Pago_Pago', '2026-11-13', 'upcoming', 'today', '2026-11-13', 'today'],
            ['Pacific/Kiritimati', '2026-11-14', 'today', 'past', '2026-11-14', 'today'],
        ]) {
            process.env.TZ = zone;
            assert.equal(p.localDate(new Date(now)), today, zone);
            assert.equal(p.eventDay(dateOnly('2026-11-14')), '2026-11-14', `${zone}: an announced date is not shifted`);
            assert.equal(p.eventDateStatus(dateOnly('2026-11-14'), now), tomorrowOnly, zone);
            assert.equal(p.eventDateStatus(dateOnly('2026-11-13'), now), yesterdayOnly, zone);
            assert.equal(p.eventDay(timed), timedDay, zone); assert.equal(p.eventDateStatus(timed, now), timedStatus, zone);
            assert.equal(p.eventDateStatus(dateOnly('2026-11-20'), now), 'upcoming'); assert.equal(p.eventDateStatus(dateOnly('2026-10-31'), now), 'past');
        }
        // Midnight: the label changes with the clock alone.
        process.env.TZ = 'Asia/Riyadh';
        const late = new Date(2026, 10, 13, 23, 59, 30).getTime();
        assert.equal(p.eventDateStatus(dateOnly('2026-11-14'), late), 'upcoming');
        assert.equal(p.eventDateStatus(dateOnly('2026-11-14'), late + 60_000), 'today');
        assert.equal(p.eventDateStatus(dateOnly('2026-11-13'), late + 60_000), 'past');
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test('exact timestamps render with the viewer zone name; date-only labels carry no clock and no zone', () => {
    const timed = event({ precision: 'time', startsAt: '2026-11-13T21:30:00Z', date: '2026-11-13' });
    const riyadh = p.eventDateLabel(timed, 'en', 'Asia/Riyadh');
    // ICU may spell a zone as GMT+3 or an abbreviation; either way a zone name must be present.
    assert.match(riyadh, /Nov 14, 2026/); assert.match(riyadh, /12:30\s?AM/); assert.match(riyadh, /GMT\+3|AST/);
    const pago = p.eventDateLabel(timed, 'en', 'Pacific/Pago_Pago');
    assert.match(pago, /Nov 13, 2026/); assert.match(pago, /10:30\s?AM/); assert.match(pago, /GMT-11|SST/);
    for (const zone of ['Asia/Riyadh', 'Pacific/Pago_Pago']) {
        const label = p.eventDateLabel(event({ date: '2026-11-14' }), 'en', zone);
        assert.match(label, /Nov 14, 2026/); assert.doesNotMatch(label, /\d:\d\d|GMT|UTC/);
    }
    assert.equal(typeof p.viewerTimeZone(), 'string'); assert.equal(p.stampLabel('nonsense', 'en'), '');
    assert.match(p.stampLabel('2026-11-13T21:30:00Z', 'en', 'Asia/Riyadh'), /Nov 14, 2026.*12:30\s?AM/);
});
test('displayed coverage: timed episodes are judged by their local day, date-only by announced date, movies by month', () => {
    const previous = process.env.TZ; process.env.TZ = 'Asia/Riyadh';
    try {
        const coverage = { from: '2026-11-10', to: '2026-11-16' };
        const episode = (extra) => event({ kind: 'episode', ...extra });
        assert.equal(p.inCoverage(episode({ date: '2026-11-17', precision: 'time', startsAt: '2026-11-16T16:00:00.000Z' }), coverage, '2026-11'), true, 'padded source date, displayed on the 16th');
        assert.equal(p.inCoverage(episode({ date: '2026-11-09', precision: 'time', startsAt: '2026-11-09T22:00:00.000Z' }), coverage, '2026-11'), true, 'padded source date, displayed on the 10th');
        assert.equal(p.inCoverage(episode({ date: '2026-11-17', precision: 'time', startsAt: '2026-11-17T10:00:00.000Z' }), coverage, '2026-11'), false);
        assert.equal(p.inCoverage(episode({ date: '2026-11-17' }), coverage, '2026-11'), false, 'padded date-only rows stay on their announced day, outside the window');
        assert.equal(p.inCoverage(episode({ date: '2026-11-16' }), coverage, '2026-11'), true);
        assert.equal(p.inCoverage(event({ kind: 'movie', date: '2026-11-25' }), coverage, '2026-11'), true);
        assert.equal(p.inCoverage(event({ kind: 'movie', date: '2026-12-01' }), coverage, '2026-11'), false);
        assert.equal(p.inCoverage(episode({ date: '2026-11-20' }), { from: null, to: null }, '2026-11'), true, 'without coverage fall back to the month');
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test('snapshots expire by their own timestamps: invalid or future is rejected, fresh rows survive, stale marks are per event', () => {
    const now = Date.parse('2026-11-10T12:00:00Z');
    const iso = (ms) => new Date(ms).toISOString();
    const base = (extra) => p.normalizeReleaseResponse({ ...payload([]), fetchedAt: iso(now), ...extra });
    assert.equal(p.pruneSnapshot(base({ fetchedAt: 'invalid' }), now), null);
    assert.equal(p.pruneSnapshot(base({ fetchedAt: iso(now + p.FUTURE_SKEW + 1000) }), now), null);
    assert.equal(p.pruneSnapshot(base({ fetchedAt: iso(now - p.MAX_STALE_AGE - 1) }), now), null);
    const mixed = base({ events: [event({ id: 'fresh', fetchedAt: iso(now) }), event({ id: 'future', fetchedAt: iso(now + 3600_000) }), event({ id: 'old', stale: true, fetchedAt: iso(now - p.MAX_STALE_AGE - 1) })] });
    assert.deepEqual(p.pruneSnapshot(mixed, now).events.map((item) => item.id), ['fresh']);
    assert.equal(p.pruneSnapshot(base({ events: [event({ id: 'fresh', fetchedAt: iso(now) })] }), now).events.length, 1);
    const unchanged = base({ events: [event({ id: 'fresh', fetchedAt: iso(now) })] });
    assert.equal(p.pruneSnapshot(unchanged, now), unchanged, 'nothing expired, so the same snapshot is returned');
    const degraded = p.degradeSnapshot(unchanged, now + 60_000);
    assert.equal(degraded.stale, true); assert.equal(degraded.events[0].stale, true); assert.equal(degraded.events[0].fetchedAt, iso(now));
    assert.equal(p.degradeSnapshot(unchanged, now + p.MAX_STALE_AGE + 1), null);
});
