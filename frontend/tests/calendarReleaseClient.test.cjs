const test = require('node:test');
const assert = require('node:assert/strict');
const { loadReleases, clearReleaseCache, MAX_STALE_AGE, TTL } = require('../src/routes/Calendar/releaseClient');

const response = (fetchedAt, sources = []) => ({
    events: [], sources, fetchedAt: new Date(fetchedAt).toISOString(), stale: false,
    coverage: { from: '2026-11-10', to: '2026-11-16', note: '' },
});
const event = (id, fetchedAt, stale = false) => ({ id, title: id, kind: 'episode', date: '2026-11-10', precision: 'date', startsAt: null,
    source: { name: 'TVmaze', url: 'https://www.tvmaze.com/episodes/1' }, detailsHref: null, fetchedAt: new Date(fetchedAt).toISOString(), stale });
const options = { month: '2026-11', region: 'SA', start: '2026-11-10' };
const ok = (data) => async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const offline = async () => { throw new Error('offline'); };

test('request and cache use the viewer zone, including separate failure fallback', async () => {
    clearReleaseCache();
    const now = Date.parse('2026-11-10T12:00:00Z');
    const urls = [];
    const fetchImpl = async (url) => { urls.push(new URL(url, 'https://streamio.test')); return ok(response(now))(); };
    await loadReleases({ ...options, timeZone: 'UTC', now: () => now, fetchImpl });
    await loadReleases({ ...options, timeZone: 'Asia/Riyadh', now: () => now, fetchImpl });
    await loadReleases({ ...options, timeZone: 'Etc/UTC', now: () => now, fetchImpl });
    assert.deepEqual(urls.map(url => url.searchParams.get('timeZone')), ['UTC', 'Asia/Riyadh']);
    await assert.rejects(loadReleases({ ...options, timeZone: 'Asia/Tokyo', now: () => now, fetchImpl: offline }), error => error.cached === null);
    for (const timeZone of ['', [], 'Invalid/Zone', 'a'.repeat(81), '+03:00'])
        await assert.rejects(loadReleases({ ...options, timeZone, fetchImpl }), /invalid_calendar_query/);
    assert.equal(urls.length, 2);
    clearReleaseCache();
});

test('failed refresh may use a cached calendar only while its original fetch timestamp is within one day', async () => {
    clearReleaseCache();
    let now = Date.parse('2026-11-10T12:00:00Z');
    await loadReleases({ ...options, now: () => now, fetchImpl: async () => new Response(JSON.stringify(response(now)), { headers: { 'Content-Type': 'application/json' } }) });
    now += 23 * 60 * 60 * 1000;
    await assert.rejects(loadReleases({ ...options, now: () => now, force: true, fetchImpl: async () => { throw new Error('offline'); } }), error => {
        assert.equal(error.cached?.stale, true); return true;
    });
    now += 2 * 60 * 60 * 1000;
    await assert.rejects(loadReleases({ ...options, now: () => now, force: true, fetchImpl: async () => { throw new Error('offline'); } }), error => {
        assert.equal(error.cached, null); return true;
    });
    assert.equal(MAX_STALE_AGE, 24 * 60 * 60 * 1000);
    clearReleaseCache();
});

test('HTTP 200 snapshots are validated like fallback data: expired, invalid, missing and future fetch times are rejected and never cached', async () => {
    clearReleaseCache();
    const now = Date.parse('2026-11-10T12:00:00Z');
    const missing = response(now); delete missing.fetchedAt;
    const cases = { expired: response(now - MAX_STALE_AGE - 1), invalid: { ...response(now), fetchedAt: 'invalid timestamp' }, missing, future: response(now + 60 * 60 * 1000) };
    for (const [name, data] of Object.entries(cases)) {
        await assert.rejects(loadReleases({ ...options, now: () => now, fetchImpl: ok(data) }), error => {
            assert.match(error.message, /calendar_snapshot_unusable/, name); assert.equal(error.cached, null, name); return true;
        });
    }
    // None of those became a fallback for a later failure.
    await assert.rejects(loadReleases({ ...options, now: () => now + 1, force: true, fetchImpl: offline }), error => {
        assert.equal(error.cached, null); return true;
    });
    // A small device/server clock difference is tolerated.
    const skewed = await loadReleases({ ...options, now: () => now, fetchImpl: ok(response(now + 60 * 1000)) });
    assert.equal(skewed.fetchedAt, new Date(now + 60 * 1000).toISOString());
    clearReleaseCache();
});

test('already-stale responses age from their original fetch time and invalid timestamps are never fallback data', async () => {
    clearReleaseCache();
    const now = Date.parse('2026-11-10T12:00:00Z');
    const nearlyExpired = response(now - MAX_STALE_AGE + 1000); nearlyExpired.stale = true;
    await loadReleases({ ...options, now: () => now, fetchImpl: ok(nearlyExpired) });
    await assert.rejects(loadReleases({ ...options, now: () => now + 500, force: true, fetchImpl: offline }), error => {
        assert.equal(error.cached?.stale, true, 'still inside its own day'); return true;
    });
    await assert.rejects(loadReleases({ ...options, now: () => now + 1001, force: true, fetchImpl: offline }), error => {
        assert.equal(error.cached, null, 'the original fetch time, not the failed retry, decides expiry'); return true;
    });
    clearReleaseCache();
});

test('expired retained events are pruned individually so fresh events survive, including on cache hits', async () => {
    clearReleaseCache();
    const now = Date.parse('2026-11-10T12:00:00Z');
    const lastMinutes = now - MAX_STALE_AGE + 3 * 60 * 1000; // valid for three more minutes
    const data = { ...response(now, [{ id: 'tvmaze', label: 'TVmaze', status: 'unavailable', stale: true,
        fetchedAt: new Date(now - MAX_STALE_AGE - 1).toISOString(), retainedFetchedAt: new Date(now - MAX_STALE_AGE - 1).toISOString() }]),
    events: [event('tvmaze-fresh', now), event('tvmaze-expired', now - MAX_STALE_AGE - 1, true), event('tvmaze-closing', lastMinutes, true)] };
    const first = await loadReleases({ ...options, now: () => now, fetchImpl: ok(data) });
    // Normalization orders same-day rows by title: closing < expired < fresh.
    assert.deepEqual(first.events.map((item) => item.id), ['tvmaze-closing', 'tvmaze-fresh'], 'an expired row must not discard fresh valid rows');
    assert.equal(first.sources[0].stale, true, 'the provider warning survives while any retained row is still present');
    assert.equal(first.sources[0].retainedFetchedAt, new Date(lastMinutes).toISOString());
    let calls = 0;
    const hit = await loadReleases({ ...options, now: () => now + 4 * 60 * 1000, fetchImpl: async () => { calls++; throw new Error('must be served from the client cache'); } });
    assert.equal(calls, 0); assert.ok(4 * 60 * 1000 < TTL);
    assert.deepEqual(hit.events.map((item) => item.id), ['tvmaze-fresh'], 'cache hits prune rows that expired since they were stored');
    clearReleaseCache();
});

test('events without their own fetch time age with the stale source that supplied them', async () => {
    clearReleaseCache();
    const now = Date.parse('2026-11-10T12:00:00Z');
    const old = new Date(now - MAX_STALE_AGE - 1).toISOString();
    const legacy = { ...response(now, [{ id: 'tvmaze', label: 'TVmaze', status: 'unavailable', stale: true, fetchedAt: old, retainedFetchedAt: old }]),
        events: [event('tvmaze-old', now), event('cinemeta-fresh', now)] };
    delete legacy.events[0].fetchedAt; delete legacy.events[1].fetchedAt;
    const data = await loadReleases({ ...options, now: () => now, fetchImpl: ok(legacy) });
    assert.deepEqual(data.events.map((item) => item.id), ['cinemeta-fresh']);
    clearReleaseCache();
});

test('failed refresh marks every retained event stale with its own fetch time and drops an expired cache entry', async () => {
    clearReleaseCache();
    let now = Date.parse('2026-11-10T12:00:00Z');
    const start = now;
    await loadReleases({ ...options, now: () => now, fetchImpl: ok({ ...response(now), events: [event('tvmaze-a', now)] }) });
    now += 23 * 60 * 60 * 1000;
    await assert.rejects(loadReleases({ ...options, now: () => now, force: true, fetchImpl: offline }), error => {
        assert.equal(error.cached.stale, true); assert.equal(error.cached.events[0].stale, true);
        assert.equal(error.cached.events[0].fetchedAt, new Date(start).toISOString()); return true;
    });
    now += 2 * 60 * 60 * 1000;
    let calls = 0;
    await assert.rejects(loadReleases({ ...options, now: () => now, fetchImpl: async () => { calls++; throw new Error('offline'); } }), error => {
        assert.equal(error.cached, null); return true;
    });
    assert.equal(calls, 1);
    clearReleaseCache();
});
