const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const policy = require('../src/routes/Board/discoveryPolicy');
const compile = (name) => babel.transformSync(fs.readFileSync(require.resolve(`../src/routes/Board/${name}`), 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const source = compile('CommunityShelf.js');
const nodes = (value) => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
const text = (value) => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text(value.children) : value || '';
const listen = () => {
    const events = new Map();
    return { addEventListener(name, fn) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); },
        removeEventListener(name, fn) { events.get(name)?.delete(fn); },
        emit(name, event = {}) { for (const fn of events.get(name) || []) fn(event); },
        count() { return [...events.values()].reduce((n, values) => n + values.size, 0); } };
};
const createElement = (type, attrs, ...children) => ({ type, attrs: attrs || {}, children });
const title = (name = 'Title') => ({ id: 'tt123', type: 'movie', name, poster: null, imdbRating: null });
const result = (items = []) => ({ items, total: items.length, failures: 0 });

function harness(language = 'en') {
    const slots = [], requests = [], navigations = []; let cursor = 0, effects = [], owner = 'alice', marker = 'alice', tree;
    const window = { ...listen(), localStorage: { getItem: () => marker } }, document = { ...listen(), hidden: false };
    const react = {
        createElement,
        useState(initial) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, next => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }]; },
        useRef(initial) { const i = cursor++; if (!slots[i]) slots[i] = { current: initial }; return slots[i]; },
        useEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((value, index) => value !== old.deps[index])) effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, { module, window, document, AbortController, require(name) {
        if (name.endsWith('/artworkFallback')) return require('../src/common/artworkFallback');
        if (name === 'react') return react;
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language } }) };
        if (name === './discoveryCopy') return require('../src/routes/Board/discoveryCopy');
        if (name === 'stremio/components/Image') return { default: 'Image' };
        if (name === 'stremio-router') return { useNavigateWithOrigin: () => ({ navigateWithOrigin: href => navigations.push(href) }) };
        if (name === 'stremio/core/accountStorage') return { getActiveAccountId: () => owner };
        if (name === './communityClient') return { loadCommunity: ({ signal }) => new Promise((resolve, reject) => requests.push({ signal, resolve, reject })) };
        if (name === './discoveryPolicy') return policy;
        if (name.endsWith('.less')) return new Proxy({}, { get: (_, key) => key });
        throw Error(`Unexpected import ${name}`);
    } });
    const render = () => { cursor = 0; effects = []; tree = module.exports(); effects.forEach(fn => fn()); return tree; };
    render();
    return { requests, window, document, navigations, render,
        get tree() { return tree; },
        get message() { return text(nodes(tree).filter(node => node.attrs.role === 'status')); },
        get links() { return nodes(tree).filter(node => node.type === 'a'); },
        get buttons() { return nodes(tree).filter(node => node.type === 'button'); },
        async settle(index, value, failed = false) { requests[index][failed ? 'reject' : 'resolve'](value); await Promise.resolve(); return render(); },
        change(next, stored = next) { owner = next; marker = stored; window.emit('streamio:account-updated'); render(); },
        dispose() { slots.forEach(slot => slot.cleanup?.()); },
    };
}

test('compact loading and empty states retain honest provenance and the actual sharing settings link', async () => {
    const h = harness();
    assert.match(h.message, /Loading community/);
    assert.match(text(h.tree), /Opted-in activity from the last 30 days/);
    assert.match(text(h.tree), /at least 3 accounts/);
    assert.match(text(h.tree), /names and exact counts stay private/);
    assert.equal(h.links[0].attrs.href, '#/settings/account');
    await h.settle(0, result());
    assert.match(h.message, /Not enough recent shared activity/);
    assert.equal(h.buttons.length, 0);
    assert.equal(nodes(h.tree).some(node => node.attrs.className === 'cards'), false);
    h.dispose();
});

test('an offline shelf explains why qualified titles have no metadata or retry action', async () => {
    const h = harness();
    const client = require('../src/routes/Board/communityClient');
    const picks = await client.loadCommunity({ fetchImpl: async url => {
        assert.equal(url, '/account/community-popular');
        return Response.json({ items: [{ type: 'series', id: 'tt123' }], windowDays: 30, minimumAccounts: 3 });
    } });
    await h.settle(0, picks);
    assert.match(h.message, /remote sources are off/i);
    assert.equal(h.buttons.length, 0);
    assert.equal(h.links.length, 1);
    h.dispose();
});

test('Arabic Home localizes status, retry and series labels while preserving artwork and title', async () => {
    const h = harness('ar-SA');
    assert.equal(h.tree.attrs.dir, 'rtl');
    assert.match(h.message, /التحميل|تحميل|الاختيارات/);
    await h.settle(0, Error('fixture'), true);
    assert.equal(text(h.buttons[0]), 'حاول مجدداً');
    h.buttons[0].attrs.onClick();
    const series = { ...title('Fixture TV'), type: 'series', poster: 'https://images.invalid/tv.jpg' };
    await h.settle(1, result([series]));
    assert.equal(h.links[1].attrs.href, '#/detail/series/tt123');
    assert.match(h.links[1].attrs['aria-label'], /Fixture TV.*مسلسل/);
    assert.equal(nodes(h.tree).find(node => node.type === 'Image').attrs.src, series.poster);
    assert.equal(nodes(h.tree).find(node => node.type === 'h3').attrs.dir, 'auto');
    h.dispose();
});

test('unrated and Arabic titles render safely; deliberate details navigation preserves modified clicks', async () => {
    const h = harness();
    await h.settle(0, result([title('عنوان عربي')]));
    assert.equal(h.links.length, 2);
    assert.equal(h.links[1].attrs.href, '#/detail/movie/tt123');
    assert.equal(h.links[1].attrs['aria-label'], 'عنوان عربي, Movie');
    assert.equal(nodes(h.tree).find(node => node.type === 'h3').attrs.dir, 'auto');
    assert.equal(nodes(h.tree).some(node => node.attrs.className === 'rating'), false);
    assert.equal(h.links[1].attrs.tabIndex, 0);
    let prevented = false;
    h.links[1].attrs.onClick({ button: 0, preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.deepEqual(h.navigations, ['#/detail/movie/tt123']);
    h.links[1].attrs.onClick({ button: 0, ctrlKey: true, preventDefault() { assert.fail('modified click'); } });
    assert.equal(h.navigations.length, 1);
    h.dispose();
});

test('API and metadata failures offer working retry and never claim insufficient shared activity', async () => {
    const h = harness();
    await h.settle(0, new Error('unavailable'), true);
    assert.match(h.message, /could not be loaded/);
    assert.doesNotMatch(h.message, /Not enough/);
    assert.equal(h.buttons[0].attrs.type, 'button');
    h.buttons[0].attrs.onClick(); h.render();
    assert.match(h.message, /Loading community/);
    await h.settle(1, { items: [], total: 2, failures: 2 });
    assert.match(h.message, /Titles qualified/);
    h.buttons[0].attrs.onClick();
    await h.settle(2, { items: [title()], total: 2, failures: 1 });
    assert.match(h.message, /Some title details/);
    assert.equal(h.links.length, 2);
    h.dispose();
});

test('account switches, mismatched storage and ABA races clear old content and ignore obsolete responses', async () => {
    const h = harness();
    await h.settle(0, result([title('Alice old')]));
    h.change('alice', 'bob');
    assert.doesNotMatch(text(h.tree), /Alice old/);
    assert.match(h.message, /Sign in/);
    h.change('bob'); const bob = h.requests.length - 1;
    h.change('alice'); const alice = h.requests.length - 1;
    assert.equal(h.requests[bob].signal.aborted, true);
    await h.settle(alice, result([title('Alice current')]));
    await h.settle(bob, result([title('Bob obsolete')]));
    assert.match(text(h.tree), /Alice current/); assert.doesNotMatch(text(h.tree), /Bob obsolete/);
    h.window.emit('streamio:account-updated'); const beforeABA = h.requests.length - 1;
    h.change('bob'); h.change('alice'); const afterABA = h.requests.length - 1;
    await h.settle(afterABA, result([title('Alice newest')]));
    await h.settle(beforeABA, result([title('Alice stale')]));
    assert.match(text(h.tree), /Alice newest/); assert.doesNotMatch(text(h.tree), /Alice stale/);
    h.dispose();
});

test('sharing changes and visible focus refresh; cleanup cancels and removes every listener', async () => {
    const h = harness(); await h.settle(0, result([title()]));
    h.window.emit('streamio:community-sharing-updated'); h.render();
    assert.equal(h.requests.length, 2); assert.equal(h.links.length, 1);
    h.document.hidden = true; h.window.emit('focus'); h.document.emit('visibilitychange');
    assert.equal(h.requests.length, 2);
    h.document.hidden = false; h.document.emit('visibilitychange');
    assert.equal(h.requests.length, 3);
    h.window.emit('focus'); assert.equal(h.requests.length, 4);
    h.window.emit('storage', { key: 'unrelated' }); assert.equal(h.requests.length, 4);
    h.window.emit('storage', { key: 'streamio-account' }); assert.equal(h.requests.length, 5);
    h.dispose(); assert.equal(h.requests.at(-1).signal.aborted, true);
    assert.equal(h.window.count(), 0); assert.equal(h.document.count(), 0);
    h.window.emit('focus'); assert.equal(h.requests.length, 5);
});

test('Board counts the optional community row accurately without moving Surprise me or the hero', () => {
    const boardSource = compile('Board.js');
    for (const [managed, continuation, navigation, cinema = false] of [[false, false, false], [true, false, false], [true, true, false], [false, false, true], [true, true, true], [true, true, true, true], [true, false, false, true]]) {
        let leadingRows;
        const mocks = {
            react: { createElement, useMemo: fn => fn(), useCallback: fn => fn, useState: value => [value, () => {}], useRef: value => ({ current: value }), useLayoutEffect() {} }, classnames: (...args) => args.filter(Boolean).join(' '),
            'stremio/common/useTranslate': () => ({ string: value => value }),
            'stremio/common/useRouteFocused': { useRouteActive: () => true },
            'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' } }) },
            'stremio/common/useVisibleCatalogs': { default: options => { leadingRows = options.leadingRows; return { catalogRows: [], scrollContainerRef: null, onScroll() {} }; } },
            'stremio/common': { useStreamingServer: () => ({ settings: null }), useNotifications: () => ({}), useProfile: () => ({ settings: {}, addons: navigation ? [{ installed: true, transportUrl: 'https://catalog.test/manifest.json', manifest: { name: 'Fixture', catalogs: [{ type: 'movie', id: 'top', name: 'Movies' }] } }] : [] }), withCoreSuspender: component => component },
            'stremio/components': { MainNavBars: 'MainNavBars', EventModal: 'EventModal', MetaRow: 'MetaRow' },
            'stremio/components/WatchCategoryNav/WatchCategoryNav': 'WatchCategoryNav',
            'stremio/common/watchCategories': require('../src/common/watchCategories'),
            '../../common/remoteSources': { cinemaActive: () => cinema },
            './useBoard': () => [{ catalogs: [] }, () => {}],
            './useContinueWatchingPreview': () => ({ items: continuation ? [title()] : [] }),
            './useLiveTvContinueWatching': { default: () => ({ items: continuation ? [title()] : [] }) },
            './styles': new Proxy({}, { get: (_, key) => key }), './BoardHero': 'BoardHero',
            './useDiscovery': () => ({ items: [], loading: true, failures: 0, retry() {} }),
            './useRecommendations': () => ({ items: [], suppressedCount: 0 }),
            './DiscoveryShelves': 'DiscoveryShelves', './ReadingShelves': 'ReadingShelves', './CommunityShelf': 'CommunityShelf', './SurpriseMe': 'SurpriseMe',
            'stremio/App/NeonWinnerAnnouncement/NeonRoundPanel': { default: 'Neon' },
            'stremio/App/NeonWinnerAnnouncement/neonFeatureFlags': { roundPanel: false },
            './StreamingServerWarning': { default: 'Warning' }, 'stremio/core/accountStorage': { isWebsiteAccount: () => managed },
        };
        const module = { exports: {} };
        vm.runInNewContext(boardSource, { module, require: name => Object.hasOwn(mocks, name) ? mocks[name] : require(`../src/routes/Board/${name.replace(/^\.\//, '')}`) });
        const scroll = nodes(module.exports()).find(node => node.attrs['data-page-scroll-root']);
        const children = scroll.children.flat(Infinity).filter(child => child && typeof child === 'object');
        assert.equal(leadingRows, children.length);
        assert.equal(leadingRows, 3 + Number(navigation || !cinema) + Number(managed) + Number(managed && !cinema) + (continuation ? 2 : 0));
        assert.deepEqual(children.slice(0, 2).map(child => child.type), ['SurpriseMe', 'BoardHero']);
        assert.equal(children.some(child => child.type === 'CommunityShelf'), managed);
        assert.equal(children.some(child => child.type === 'ReadingShelves'), managed && !cinema);
        const links = children.find(child => child.type === 'WatchCategoryNav')?.attrs.links || [];
        assert.deepEqual(links.map(link => link.id), [...(navigation ? ['movie'] : []), ...(cinema ? [] : ['books', 'manga'])]);
    }
});
