const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/playerEpisodeActionsHarness.cjs');

// Run both real selected-row effects against a measured scroll-root model.
// Native movement and focus preservation remain compiled-browser checks.
for (const surface of ['Details', 'player drawer']) {
    const details = surface === 'Details';
    const source = details ? 'routes/Details/Videos/Video.tsx' : 'components/Video/Video.js';
    const setup = ({ reducedMotion, selected = true, visible = false, mediaQueryAvailable = true } = {}) => {
        const calls = [];
        const parent = { scrollTop: 50, scrollTo: value => calls.push({ method: 'to', ...value }),
            scrollBy: value => calls.push({ method: 'by', ...value }) };
        const env = { reducedMotion, mediaQueryAvailable, scrollParent: parent,
            containerRect: { top: 100, bottom: 400 },
            rowRect: visible ? { top: 150, bottom: 220 } : { top: 600, bottom: 670 } };
        const h = harness(env, source);
        const video = { id: 'show:1:100', title: 'Episode 100', season: 1, episode: 100,
            watched: false, progress: 10, deepLinks: { metaDetailsStreams: '#/detail/series/show/show%3A1%3A100' } };
        const common = { selected, seasonWatched: false };
        h.render(details ? { ...common, video, minutesLeft: 5, onSelect() {}, onMarkVideoWatched() {}, onMarkSeasonWatched() {} } :
            { ...common, ...video, onMarkVideoAsWatched() {}, onMarkSeasonAsWatched() {} });
        return { h, calls };
    };
    for (const reducedMotion of [true, false]) {
        test(surface + ' selected episode honors reduced motion=' + reducedMotion + ' without changing its scroll root or destination', () => {
            const { h, calls } = setup({ reducedMotion });
            assert.equal(calls.length, 1);
            assert.equal(calls[0].method, details ? 'to' : 'by');
            assert.equal(calls[0].top, details ? 320 : 270);
            assert.equal(calls[0].behavior, reducedMotion ? 'auto' : 'smooth');
            if (reducedMotion) assert.deepEqual(h.env.mediaQueries, ['(prefers-reduced-motion: reduce)']);
            assert.equal(h.env.navigationCalls.length, 0);
            assert.equal(h.env.dispatches.length, 0);
        });
    }
    test(surface + ' preserves compatibility when matchMedia is unavailable', () => {
        const { calls } = setup({ mediaQueryAvailable: false });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].behavior, 'smooth');
    });
    test(surface + ' leaves a visible selected episode in place', () => {
        const { calls } = setup({ visible: true, reducedMotion: true });
        assert.deepEqual(calls, []);
    });
    test(surface + ' never scrolls an unselected row into view', () => {
        const { calls } = setup({ selected: false, reducedMotion: true });
        assert.deepEqual(calls, []);
    });
}
