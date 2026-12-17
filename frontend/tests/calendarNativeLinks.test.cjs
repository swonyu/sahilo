const test = require('node:test');
const assert = require('node:assert/strict');
const { mountActualComponent, nodes } = require('./helpers/actualModuleHarness.cjs');
const Button = Symbol('Button'), Episode = Symbol('Episode');
const href = '#/detail/series/owned/owned-episode';
const profile = { settings: { hideSpoilers: true } };
const date = { year: 2026, month: 11, day: 17 };
const props = { selected: null, date, monthInfo: { today: 17, days: 30, firstWeekday: 0 },
    items: [{ id: 'owned-episode', name: 'Owned series', title: 'Owned episode', deepLinks: { metaDetailsStreams: href } }], profile, onClick() {} };
function fixture(kind) {
    const navigated = [], selected = [];
    const render = mountActualComponent(kind === 'cell' ? 'routes/Calendar/Table/Cell/Cell.tsx' : 'routes/Calendar/List/Item/Item.tsx', {
        'stremio-router': { useNavigateWithOrigin: () => ({ navigateWithOrigin: target => navigated.push(target) }) },
        'stremio/components': { Button, HorizontalScroll: Symbol('HorizontalScroll'), Image: Symbol('Image') },
        '@stremio/stremio-icons/react': { __esModule: true, default: Symbol('Icon') },
        '../../Episode': { __esModule: true, default: Episode },
        '../../useCalendarDate': { __esModule: true, default: () => ({ toDayMonth: () => '17 November' }) },
    });
    const tree = render({ ...props, onClick: value => selected.push(value) });
    let click;
    if (kind === 'cell') {
        const link = nodes(tree).find(node => node.type === Button && node.attrs.href);
        assert.equal(link.attrs.href, href); click = link.attrs.onClick;
    } else {
        const episode = nodes(tree).find(node => node.type === Episode);
        const renderEpisode = mountActualComponent('routes/Calendar/Episode/Episode.tsx', {
            'stremio/common/workspaceUiCopy': { workspaceUiCopy: () => ({ direction: 'ltr', episodeLabel: () => 'Episode 1' }) },
            '@stremio/stremio-icons/react': { __esModule: true, default: Symbol('Icon') },
            'stremio/components': { Button, Image: Symbol('Image') },
        });
        const native = nodes(renderEpisode(episode.attrs)).find(node => node.type === Button);
        assert.equal(native.attrs.href, href); click = native.attrs.onClick;
    }
    return { click, navigated, selected };
}
function event(overrides = {}) {
    return { button: 0, defaultPrevented: false, propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; }, ...overrides };
}
for (const kind of ['cell', 'list']) {
    test(kind + ' primary activation preserves the exact route and stops day selection', () => {
        const h = fixture(kind), e = event(); h.click(e);
        assert.deepEqual(h.navigated, [href]); assert.equal(e.defaultPrevented, true); assert.equal(e.propagationStopped, true);
    });
    for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
        test(kind + ' preserves native navigation for ' + JSON.stringify(extra), () => {
            const h = fixture(kind), e = event(extra); h.click(e);
            assert.equal(e.defaultPrevented, false, 'a modified link must remain available to the browser');
            assert.deepEqual(h.navigated, [], 'do not navigate the current route');
            assert.equal(e.propagationStopped, true, 'do not also activate the containing day');
        });
    }
    test(kind + ' honors an already-cancelled link without invoking route navigation', () => {
        const h = fixture(kind), e = event({ defaultPrevented: true }); h.click(e);
        assert.deepEqual(h.navigated, []); assert.equal(e.defaultPrevented, true);
    });
}
