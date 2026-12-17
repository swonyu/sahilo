const test = require('node:test');
const assert = require('node:assert/strict');
const { pruneSnapshot, degradeSnapshot, normalizeReleaseResponse, MAX_STALE_AGE } = require('../src/routes/Calendar/releasePolicy');
const now = Date.parse('2026-11-13T12:00:00Z');
const stamp = ms => new Date(ms).toISOString();
const snapshot = extra => normalizeReleaseResponse({ events: [], sources: [], fetchedAt: stamp(now), coverage: { from: '2026-11-13', to: '2026-11-19' }, ...extra });
const row = (id, fetchedAt) => ({ id, title: id, kind: 'episode', date: '2026-11-13', stale: true, fetchedAt, source: { name: 'TVmaze', url: 'https://www.tvmaze.com/episodes/1' } });

test('cold provider failure retains status details without pretending it has fetched event data', () => {
    const data = snapshot({ fetchedAt: null, checkedAt: stamp(now), nextRefreshAt: stamp(now + 300000), sources: [
        { id: 'tvmaze', label: 'TVmaze', status: 'unavailable' }, { id: 'cinemeta', label: 'Movie dates', status: 'unavailable', pending: true }
    ] });
    const view = pruneSnapshot(data, now);
    assert.ok(view); assert.equal(view.statusOnly, true); assert.equal(view.sources[1].pending, true);
    assert.equal(degradeSnapshot(view, now), null, 'status-only is never offline event fallback');
    assert.equal(pruneSnapshot({ ...data, checkedAt: stamp(now - MAX_STALE_AGE) }, now), null);
    assert.equal(pruneSnapshot({ ...data, events: [row('tvmaze-invalid', stamp(now))] }, now), null);
});

test('provider warning ages with oldest surviving stale row after an older row expires', () => {
    const expired = stamp(now - MAX_STALE_AGE), retained = stamp(now - 3600000);
    const data = snapshot({ events: [row('tvmaze-expired', expired), row('tvmaze-retained', retained)],
        sources: [{ id: 'tvmaze', label: 'TVmaze', status: 'partial', stale: true, retainedFetchedAt: expired, fetchedAt: stamp(now) }] });
    const view = pruneSnapshot(data, now);
    assert.deepEqual(view.events.map(event => event.id), ['tvmaze-retained']);
    assert.equal(view.sources[0].stale, true); assert.equal(view.sources[0].retainedFetchedAt, retained);
});

test('frontend expires snapshots at the same exact 24-hour boundary as gateway', () => {
    assert.equal(pruneSnapshot(snapshot({ fetchedAt: stamp(now - MAX_STALE_AGE) }), now), null);
    assert.ok(pruneSnapshot(snapshot({ fetchedAt: stamp(now - MAX_STALE_AGE + 1) }), now));
});
