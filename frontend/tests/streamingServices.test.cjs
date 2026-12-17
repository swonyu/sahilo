const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { createInstance } = require('i18next');
const { INTERFACE_LANGUAGE, interfaceI18nOptions } = require('../src/common/interfaceLanguage');
const { getService, getServiceCatalogs, getServiceCatalogIndex, normalizeType, safeLabel } = require('../src/routes/StreamingServices/servicesPolicy');
const { US_INTEREST_Q3_2026, RANKING_SOURCE, normalizeOrder } = require('../src/routes/StreamingServices/servicesRanking');
const { servicesCopy } = require('../src/routes/StreamingServices/servicesCopy');
const catalog = (name = 'Netflix', type = 'movie', id = `${name}-${type}`) => ({ name, type, id });
const addon = (catalogs, extra = {}) => ({ transportUrl: 'https://catalog.example.invalid/manifest.json', manifest: { name: 'Fixture catalog', catalogs }, ...extra });

test('recognizes explicit service labels and common catalog qualifiers', () => {
    for (const [label, expected] of [['Netflix', 'netflix'], ['Popular Netflix Movies', 'netflix'], ['Apple TV+', 'apple-tv'], ['Apple TV Plus', 'apple-tv'], ['Disney+ Series', 'disney-plus'], ['HBO Max', 'hbo-max'], ['Max', 'hbo-max'], ['HBO', 'hbo'], ['Prime Video', 'prime-video'], ['Amazon Prime Video', 'prime-video'], ['Hulu', 'hulu'], ['Paramount+', 'paramount-plus'], ['Peacock', 'peacock'], ['Crunchyroll', 'crunchyroll'], ['MUBI', 'mubi'], ['شاهد مسلسلات', 'shahid']]) {
        assert.equal(getService(label)?.id, expected, label);
    }
});
test('keeps STARZ and STARZPLAY separate, including spaced labels', () => {
    for (const label of ['STARZPLAY', 'STARZ Play', 'STARZ-PLAY']) assert.equal(getService(label)?.id, 'starzplay');
    assert.equal(getService('STARZ Movies')?.id, 'starz');
    assert.equal(getService('STARZPLAY Original Series'), null, 'unrecognized qualifier stays conservative');
});
test('rejects ambiguous names, titles and mixed services rather than inventing associations', () => {
    for (const label of ['Mad Max', 'After Netflix', 'Not Netflix', 'Netflix alternatives', 'Netflix and Disney+', 'Netflixish', 'My Netflix', 'Apple', 'Disney', 'TV+', 'Newflix', 'Starzplayer', '', null, 1]) assert.equal(getService(label), null, String(label));
});
test('only catalog names establish associations, never addon names, IDs or URL', () => {
    const data = [addon([catalog('Popular', 'movie', 'netflix')], { transportUrl: 'https://netflix.example.invalid/manifest.json', manifest: { name: 'Netflix', catalogs: [catalog('Popular', 'movie', 'netflix')] } })];
    assert.deepEqual(getServiceCatalogs(data), []);
});
test('sorts services and catalogs A–Z and counts catalog records, not titles', () => {
    const data = [addon([catalog('STARZ'), catalog('Netflix'), catalog('Apple TV+'), catalog('Netflix Popular'), catalog('Netflix Movies')])];
    const groups = getServiceCatalogs(data);
    assert.deepEqual(groups.map(g => g.name), ['Apple TV', 'Netflix', 'STARZ']);
    assert.deepEqual(groups[1].catalogs.map(c => c.name), ['Netflix', 'Netflix Movies', 'Netflix Popular']);
});
test('filters movie and series catalogs without inferring absent types', () => {
    const data = [addon([catalog('Netflix'), catalog('Netflix', 'series'), catalog('STARZ', 'series'), catalog('Hulu', 'tv')])];
    assert.equal(getServiceCatalogs(data).flatMap(g => g.catalogs).length, 3);
    assert.equal(getServiceCatalogs(data, 'movie').flatMap(g => g.catalogs).length, 1);
    assert.equal(getServiceCatalogs(data, 'series').flatMap(g => g.catalogs).length, 2);
    assert.equal(normalizeType('invalid'), 'all');
    assert.equal(getServiceCatalogs(data, 'invalid').flatMap(g => g.catalogs).length, 3);
});
test('handles missing, malformed, explicitly uninstalled and duplicate addons safely', () => {
    const configured = addon([catalog(), catalog()]);
    for (const missing of [null, undefined, {}, 'bad']) assert.deepEqual(getServiceCatalogs(missing), []);
    const groups = getServiceCatalogs([null, {}, addon([null]), addon([catalog()], { installed: false }), configured, configured]);
    assert.equal(groups.length, 1); assert.equal(groups[0].catalogs.length, 1);
});
test('excludes required search/genre extras, accepts optional extras, and supports legacy required fields', () => {
    const data = [addon([
        { ...catalog('Netflix', 'movie', 'search'), extra: [{ name: 'search', isRequired: true }] },
        { ...catalog('Netflix', 'movie', 'legacy'), extraRequired: ['genre'] },
        { ...catalog('Netflix', 'movie', 'optional'), extra: [{ name: 'genre', isRequired: false }] },
        { ...catalog('Netflix', 'movie', 'broken-extra'), extra: 'genre' },
        { ...catalog('Netflix', 'movie', 'broken-required'), extraRequired: 'search' },
    ])];
    assert.equal(getServiceCatalogs(data)[0].catalogs.length, 1);
    assert.match(getServiceCatalogs(data)[0].catalogs[0].path, /optional$/);
});
test('refuses unsafe transport protocols, credentials, fragments and malformed catalog identifiers', () => {
    for (const transportUrl of ['javascript:alert(1)', 'data:text/plain,x', '//other.test/manifest.json', 'https://name:secret@example.invalid/', 'https://example.invalid/#secret', 'https://example.invalid/line\nbreak', 'nonsense']) assert.deepEqual(getServiceCatalogs([addon([catalog()], { transportUrl })]), []);
    const badIds = ['', ' ', 1, null, 'line\nbreak', '\ud800'];
    for (const id of badIds) assert.deepEqual(getServiceCatalogs([addon([catalog('Netflix', 'movie', id)])]), []);
});
test('encodes configured Browse targets and preserves only safe display provenance', () => {
    const transportUrl = 'https://catalog.example.invalid/a path/manifest.json';
    assert.deepEqual(getServiceCatalogs([addon([catalog()], { transportUrl })]), []);
    const configured = addon([catalog('Netflix', 'movie', 'catalog/one?x=1#two')]);
    const row = getServiceCatalogs([configured])[0].catalogs[0];
    assert.equal(row.path, `/discover/${encodeURIComponent(configured.transportUrl)}/movie/catalog%2Fone%3Fx%3D1%23two`);
    assert.equal(row.source, 'Fixture catalog');
    const sourceHidden = getServiceCatalogs([addon([catalog()], { manifest: { name: 'https://example.invalid/private', catalogs: [catalog()] } })])[0].catalogs[0];
    assert.equal(sourceHidden.source, null);
    for (const label of ['token=do-not-display', 'api_key: hidden', 'https://example.invalid/private', 'a\u202e reversed', 'a\nline']) assert.equal(safeLabel(label), null);
});
test('does not mutate configured addon metadata or persist a copy', () => {
    const data = [addon([catalog('STARZ'), catalog('Netflix')])];
    const before = JSON.stringify(data);
    Object.freeze(data[0].manifest.catalogs); Object.freeze(data[0].manifest); Object.freeze(data[0]); Object.freeze(data);
    getServiceCatalogs(data, 'movie');
    assert.equal(JSON.stringify(data), before);
});
test('Services copy follows the English interface policy and explicitly qualifies access and popularity', () => {
    const en = servicesCopy(INTERFACE_LANGUAGE);
    for (const language of ['en', 'ar-SA', 'ar-AR', 'ara', 'fr', undefined]) assert.equal(servicesCopy(language), en);
    assert.equal(en.direction, 'ltr');
    assert.equal(en.filter, 'Content type');
    assert.match(en.notice, /does not confirm.*subscription.*region.*playback/);
    assert.match(en.order, /not ranked by popularity/);
    assert.match(en.summary(1, 1), /1 service · 1 configured catalog$/);
});

const componentSource = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/StreamingServices/StreamingServices'), 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text(value.children) : value || '';
function harness(addons, initial = '', language = 'en') {
    let query = new URLSearchParams(initial), tree;
    const history = [query.toString()]; let cursor = 0;
    class Component { constructor() {} setState(next) { this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) }; } }
    const module = { exports: {} };
    vm.runInNewContext(componentSource, { module, URLSearchParams, require(name) {
        if (name === 'react') return { Component, Fragment: 'Fragment', createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }), useId: () => 'fixture-id', useMemo: cb => cb() };
        if (name === 'prop-types') return { array: {}, bool: {}, func: {} };
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language } }) };
        if (name === 'react-router-dom') return { Link: 'Link', useSearchParams: () => [query, next => { query = next; history.splice(++cursor); history.push(query.toString()); }] };
        if (name === 'stremio/common/useProfile') return () => ({ addons });
        if (name === 'stremio/common/CoreSuspender') return { withCoreSuspender: component => component };
        if (name === 'stremio/components') return { MainNavBars: 'MainNavBars' };
        if (name === './CollectionView') return { CollectionIndex: 'CollectionIndex', CollectionDetails: 'CollectionDetails' };
        if (name === './styles.less') return new Proxy({}, { get: (_, key) => key });
        if (name.startsWith('./')) return require(`../src/routes/StreamingServices/${name.slice(2)}`);
        throw Error(name);
    } });
    const render = () => { tree = module.exports.ServicesContent({ addons }); return tree; };
    render();
    return { module: module.exports, render, get tree() { return tree; }, get query() { return query; }, history,
        visit(path) { query = new URL(path, 'https://fixture.invalid').searchParams; history.splice(++cursor); history.push(query.toString()); render(); },
        select(value) { nodes(tree).find(n => n.type === 'select').attrs.onChange({ target: { value } }); render(); },
        back() { query = new URLSearchParams(history[Math.max(0, --cursor)]); render(); },
        forward() { query = new URLSearchParams(history[Math.min(history.length - 1, ++cursor)]); render(); },
    };
}
test('actual component filter navigation supports repeat, Back/Forward and unrelated query preservation', () => {
    const h = harness([addon([catalog(), catalog('STARZ', 'series')])], 'from=fixture');
    h.select('movie'); assert.equal(h.query.get('type'), 'movie'); assert.equal(h.query.get('from'), 'fixture');
    assert.match(text(h.tree), /1 service · 1 configured catalog/);
    h.select('movie'); assert.equal(h.history.length, 2, 'repeat does not add a history entry');
    h.select('series'); assert.match(text(h.tree), /STARZ/); assert.doesNotMatch(text(h.tree), /Netflix/);
    h.back(); assert.equal(h.query.get('type'), 'movie'); assert.match(text(h.tree), /Netflix/);
    h.forward(); assert.equal(h.query.get('type'), 'series');
    h.select('all'); assert.equal(h.query.has('type'), false); assert.equal(h.query.get('from'), 'fixture');
});
test('Services and Collections view links retain filters through collection selection and Back', () => {
    const h = harness([addon([catalog()])], 'type=movie&order=az&from=fixture');
    const links = () => nodes(h.tree).find(n => n.attrs['aria-label'] === 'Services views').children;
    assert.equal(links()[0].attrs['aria-current'], 'page');
    h.visit(links()[1].attrs.to);
    assert.equal(links()[1].attrs['aria-current'], 'page');
    assert.ok(nodes(h.tree).some(n => n.type === 'CollectionIndex'));
    assert.ok(!nodes(h.tree).some(n => n.type === 'select'));
    h.visit('/services?type=movie&order=az&from=fixture&view=collections&collection=the-hobbit');
    assert.equal(nodes(h.tree).find(n => n.type === 'CollectionDetails').attrs.collection.id, 'the-hobbit');
    h.visit(links()[0].attrs.to);
    assert.equal(h.query.get('type'), 'movie');
    assert.equal(h.query.get('order'), 'az');
    assert.equal(h.query.get('from'), 'fixture');
    h.back();
    assert.ok(nodes(h.tree).some(n => n.type === 'CollectionDetails'));
    h.back();
    assert.ok(nodes(h.tree).some(n => n.type === 'CollectionIndex'));
    h.back();
    assert.ok(nodes(h.tree).some(n => n.type === 'select'));
});
test('component uses native labelled control, live summary, semantic service headings and named Browse links', () => {
    const h = harness([addon([catalog()])]); const all = nodes(h.tree);
    const select = all.find(n => n.type === 'select'), label = all.find(n => n.type === 'label');
    assert.equal(select.attrs.id, label.attrs.htmlFor);
    assert.equal(all.find(n => n.attrs.role === 'status').attrs['aria-live'], 'polite');
    assert.equal(all.find(n => n.type === 'section').attrs['aria-labelledby'], all.find(n => n.type === 'h2').attrs.id);
    const link = all.find(n => n.type === 'Link' && n.attrs.to.startsWith('/discover/'));
    assert.match(link.attrs['aria-label'], /Netflix.*Movies.*Browse/);
});
test('filtered empty state offers reset; no-service state remains truthful and exposes no addon administration', () => {
    const h = harness([addon([catalog()])], 'type=series');
    assert.match(text(h.tree), /No service-labelled catalogs match/);
    const reset = nodes(h.tree).find(n => n.type === 'button'); assert.equal(reset.attrs.type, 'button');
    reset.attrs.onClick(); h.render(); assert.equal(h.query.has('type'), false); assert.match(text(h.tree), /Netflix/);
    const empty = harness([]); assert.match(text(empty.tree), /No service-labelled catalogs are configured/);
    assert.equal(nodes(empty.tree).some(n => n.attrs.to?.startsWith('/addons')), false);
});
test('unknown filter falls back to All while Arabic catalog and source names retain bidi isolation', () => {
    const name = 'شاهد مسلسلات', source = 'المجموعات العربية';
    const data = [addon([], { manifest: { name: source, catalogs: [catalog(name, 'series')] } })];
    const before = JSON.stringify(data);
    const h = harness(data, 'type=unexpected', 'ar-SA');
    assert.equal(nodes(h.tree).find(n => n.type === 'select').attrs.value, 'all');
    assert.equal(nodes(h.tree).find(n => n.attrs.dir)?.attrs.dir, 'ltr');
    assert.match(text(h.tree), /Content type/);
    assert.match(text(h.tree), /Catalog source:/);
    for (const label of [name, source]) assert.ok(nodes(h.tree).some(n => n.type === 'bdi' && text(n) === label));
    const link = nodes(h.tree).find(n => n.type === 'Link' && n.attrs.to.startsWith('/discover/'));
    assert.equal(link.attrs['aria-label'], `Open ${name} · Series in Browse`);
    assert.equal(link.attrs.to, getServiceCatalogs(data)[0].catalogs[0].path);
    assert.equal(JSON.stringify(data), before);
});
test('real legacy locale requests leave Services controls, status and navigation copy in English', async () => {
    const i18n = createInstance();
    await i18n.init(interfaceI18nOptions);
    try {
        for (const requested of ['ar-AR', 'ar-SA', 'ar', 'ara', 'fr-FR', 'en-US']) {
            await i18n.changeLanguage(requested);
            const languageBefore = i18n.language;
            assert.equal(i18n.resolvedLanguage, INTERFACE_LANGUAGE);
            const h = harness([addon([catalog()])], '', i18n.language);
            assert.equal(nodes(h.tree).find(n => n.type === 'label').children[0], 'Content type', requested);
            assert.equal(nodes(h.tree).find(n => n.attrs.dir)?.attrs.dir, 'ltr', requested);
            assert.equal(servicesCopy(i18n.language).nav, 'Services', requested);
            assert.match(text(h.module.ServicesStatus({ loading: true })), /Loading configured catalogs/);
            assert.match(text(h.module.ServicesStatus({ onRetry() {} })), /Try again/);
            assert.equal(i18n.language, languageBefore, 'reading Services copy must not mutate global locale state');
        }
    } finally { i18n.off(); }
});
test('actual loading/error components have appropriate roles, retry and Browse escape', () => {
    const h = harness([]);
    const loading = h.module.ServicesStatus({ loading: true });
    assert.equal(nodes(loading).find(n => n.attrs.role)?.attrs.role, 'status');
    assert.equal(nodes(loading).find(n => n.attrs['aria-busy'])?.attrs['aria-busy'], 'true');
    let attempts = 0;
    const error = h.module.ServicesStatus({ onRetry: () => attempts++ });
    assert.equal(nodes(error).find(n => n.attrs.role)?.attrs.role, 'alert');
    nodes(error).find(n => n.type === 'button').attrs.onClick(); assert.equal(attempts, 1);
    assert.equal(nodes(error).find(n => n.type === 'Link').attrs.to, '/discover');
    const boundary = new h.module({}); boundary.state = { ...boundary.state, ...h.module.getDerivedStateFromError() };
    assert.equal(boundary.state.failed, true); boundary.retry(); assert.equal(boundary.state.failed, false); assert.equal(boundary.state.attempt, 1);
});
test('Services navigation coexists with restored Calendar and preserves existing numeric shortcuts', () => {
    const read = path => fs.readFileSync(require.resolve(`../src/${path}`), 'utf8');
    assert.match(read('router/routerPaths.tsx'), /path: '\/services'[\s\S]*?<routes.StreamingServices/);
    assert.match(read('routes/index.js'), /StreamingServices,/);
    const nav = read('components/MainNavBars/MainNavBars.tsx');
    assert.match(nav, /id: 'services'.*href: '\/services'/);
    assert.match(nav, /id: 'calendar'/);
    const menu = read('components/NavBar/HorizontalNavBar/NavMenu/NavMenuContent.js');
    assert.match(menu, /href=\{'#\/services'\}/); assert.match(menu, /href=\{'#\/calendar'\}/);
    assert.match(read('App/App.js'), /NAVIGATE_TABS_ROUTES = \['\/', '\/discover', '\/library', '\/addons', '\/settings', '\/calendar'\]/);
});

test('dated US-interest ordering uses verified figures, alphabetical ties and unranked services last', () => {
    const data = [addon([catalog('MUBI'), catalog('STARZPLAY'), catalog('STARZ'), catalog('HBO'), catalog('HBO Max'), catalog('Apple TV+'), catalog('Netflix'), catalog('Hulu'), catalog('Peacock'), catalog('Peacock Premium'), catalog('Prime Video')])];
    const groups = getServiceCatalogs(data, 'all', 'us-interest');
    assert.deepEqual(groups.map(g => g.id), ['netflix', 'prime-video', 'apple-tv', 'hulu', 'hbo-max', 'peacock-premium', 'starz', 'hbo', 'mubi', 'peacock', 'starzplay']);
    assert.equal(US_INTEREST_Q3_2026.starz, 1); assert.equal(US_INTEREST_Q3_2026.starzplay, undefined);
    assert.equal(US_INTEREST_Q3_2026.hbo, undefined); assert.equal(US_INTEREST_Q3_2026.peacock, undefined);
    assert.equal(RANKING_SOURCE.periodStart, '2026-07-01'); assert.equal(RANKING_SOURCE.periodEnd, '2026-09-30');
    assert.match(RANKING_SOURCE.url, /2026\/10\/06/);
    assert.equal(normalizeOrder('invalid'), 'us-interest');
});
test('order selection is URL backed, preserves content type and supports history without duplicate entries', () => {
    const h = harness([addon([catalog('Apple TV+'), catalog('Netflix')])], 'type=movie');
    const change = value => { nodes(h.tree).find(n => n.type === 'select' && n.attrs.id.endsWith('-order')).attrs.onChange({ target: { value } }); h.render(); };
    const headings = () => nodes(h.tree).filter(n => n.type === 'h2').map(text);
    assert.deepEqual(headings(), ['Netflix', 'Apple TV']);
    change('az'); assert.deepEqual(headings(), ['Apple TV', 'Netflix']); assert.equal(h.query.get('type'), 'movie');
    change('az'); assert.equal(h.history.length, 2); h.back(); assert.deepEqual(headings(), ['Netflix', 'Apple TV']);
    h.forward(); assert.equal(h.query.get('order'), 'az');
});

test('horizontal rail reveals both clipped edges on focus without changing vertical scroll or focus', () => {
    const source = babel.transformSync(fs.readFileSync(require.resolve('../src/components/NavBar/VerticalNavBar/VerticalNavBar.js'), 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
    const module = { exports: {} };
    vm.runInNewContext(source, { module, require(name) {
        if (name === 'react') return { memo: f => f, forwardRef: f => f, useCallback: f => f, createElement: (type, attrs, ...children) => ({ type, attrs, children }) };
        if (name === 'prop-types') return { string: {}, bool: {}, func: {}, shape: () => ({}), arrayOf: () => ({}) };
        if (name === 'classnames') return () => 'rail';
        if (name === 'react-i18next') return { useTranslation: () => ({ t: v => v }) };
        if (name === './NavTabButton') return 'Tab';
        if (name === './styles') return {};
        throw Error(name);
    } });
    const tree = module.exports({ tabs: [] }, null);
    let focuses = 0;
    const rail = { clientWidth: 390, scrollWidth: 520, scrollLeft: 0, scrollTop: 19, getBoundingClientRect: () => ({ left: 0, right: 390 }) };
    const target = (left, right) => ({ getBoundingClientRect: () => ({ left, right }), focus: () => focuses++ });
    tree.attrs.onFocusCapture({ currentTarget: rail, target: target(368, 440) });
    assert.equal(rail.scrollLeft, 50); assert.equal(rail.scrollTop, 19); assert.equal(focuses, 0);
    rail.scrollLeft = -40; // RTL scroll offsets can be negative.
    tree.attrs.onFocusCapture({ currentTarget: rail, target: target(-20, 52) });
    assert.equal(rail.scrollLeft, -60); assert.equal(rail.scrollTop, 19);
    tree.attrs.onFocusCapture({ currentTarget: rail, target: target(50, 122) }); assert.equal(rail.scrollLeft, -60);
    rail.clientWidth = rail.scrollWidth;
    tree.attrs.onFocusCapture({ currentTarget: rail, target: target(-50, 22) }); assert.equal(rail.scrollLeft, -60, 'desktop rail does not scroll');
});

// Read the real registered path and use the installed router, not a hand-written
// decoder or a string-only encoding assertion. All fixture URLs are synthetic.
const { matchRoutes } = require('react-router-dom');
const discoverRoute = fs.readFileSync(require.resolve('../src/router/routerPaths.tsx'), 'utf8').match(/path: '(\/discover[^']*)'/)[1];
function assertExactCatalogRoute(transportUrl, id, type = 'movie') {
    const index = getServiceCatalogIndex([addon([catalog('Netflix', type, id)], { transportUrl })]);
    assert.equal(index.hasUnsupportedRoutes, false);
    const path = index.groups[0].catalogs[0].path;
    const params = matchRoutes([{ path: discoverRoute }], path)[0].params;
    assert.deepEqual(params, { transportUrl, type, catalogId: id });
}
test('actual router rejects literal uppercase encoded slashes in transport paths, queries and catalog IDs', () => {
    const cases = [
        ['https://catalog.example.test/a%2Fb/manifest.json', 'ordinary'],
        ['https://catalog.example.test/manifest.json?signature=fixture%2Fvalue', 'ordinary'],
        ['https://catalog.example.test/manifest.json', 'with%2Fencoded'],
        ['https://catalog.example.test/manifest.json', '%2F'],
        ['https://catalog.example.test/a%2fb/manifest.json', 'mixed%2fand%2F'],
    ];
    for (const [transportUrl, id] of cases) {
        const naivePath = `/discover/${encodeURIComponent(transportUrl)}/movie/${encodeURIComponent(id)}`;
        const actual = matchRoutes([{ path: discoverRoute }], naivePath)[0].params;
        assert.ok(actual.transportUrl !== transportUrl || actual.catalogId !== id, 'fixture must reproduce router corruption');
        const index = getServiceCatalogIndex([addon([catalog('Netflix', 'movie', id)], { transportUrl })]);
        assert.deepEqual(index, { groups: [], hasUnsupportedRoutes: true });
    }
});
test('actual router preserves valid slash, lowercase and nested percent escapes without blanket rejection', () => {
    for (const value of ['literal/slash', 'with%2fencoded', '%252F', '%252f', '%25252F', 'literal%25value', 'literal%', 'part%3Fquery%23fragment', 'العربية']) {
        assertExactCatalogRoute(`https://catalog.example.test/${value}/manifest.json`, value);
    }
    assertExactCatalogRoute('https://catalog.example.test/manifest.json', 'catalog/one?x=1#two', 'series');
});
test('actual router keeps valid signed-query fixtures byte-for-byte and excludes only broken peers', () => {
    const transportUrl = 'https://catalog.example.test/manifest.json?signature=fixture%2bvalue%3D%3D&scope=folder%252Ffile&expires=20300101&tag=a+b&tag=c%26d';
    assertExactCatalogRoute(transportUrl, 'signed?key=fixture%25value&lang=العربية');
    const index = getServiceCatalogIndex([addon([catalog('Netflix', 'movie', 'bad%2Fid'), catalog('Netflix', 'series', 'good/id')], { transportUrl })]);
    assert.equal(index.hasUnsupportedRoutes, true); assert.equal(index.groups[0].catalogs.length, 1);
    assert.equal(getServiceCatalogIndex([addon([catalog('Netflix', 'movie', 'bad%2Fid')])], 'series').hasUnsupportedRoutes, false);
});
test('omission notice is aggregate, respects the UI policy and never displays rejected target/configuration values', () => {
    const marker = 'synthetic-private-marker';
    const data = [addon([catalog('Netflix', 'movie', `${marker}%2Fcatalog`)], { transportUrl: `https://catalog.example.test/${marker}/manifest.json` })];
    for (const language of ['en', 'ar-SA']) {
        const h = harness(data, '', language);
        const notes = nodes(h.tree).filter(n => n.attrs.role === 'note');
        assert.equal(notes.length, 1); assert.equal(text(notes[0]), servicesCopy(language).unsupportedRoutes);
        assert.ok(text(h.tree).includes(servicesCopy(language).unavailableEmpty));
        assert.ok(!text(h.tree).includes(servicesCopy(language).empty), 'does not claim a configured but excluded catalog is absent');
        assert.equal(JSON.stringify(h.tree).includes(marker), false);
        assert.equal(nodes(h.tree).filter(n => n.type === 'Link' && n.attrs.to?.startsWith('/discover/')).length, 0);
    }
    const valid = harness([addon([catalog()])]); assert.equal(nodes(valid.tree).some(n => n.attrs.role === 'note'), false);
});

test('compact cards show each service name once and each shared source once', () => {
    const h = harness([addon([catalog('Netflix'), catalog('Netflix', 'series')])]);
    const card = nodes(h.tree).find(n => n.type === 'section');
    const all = nodes(card);
    assert.equal((text(card).match(/Netflix/g) || []).length, 1);
    assert.equal((text(card).match(/Fixture catalog/g) || []).length, 1);
    assert.deepEqual(all.filter(n => n.attrs.className === 'catalog-type').map(text), ['Movies', 'Series']);
    assert.equal(all.filter(n => n.type === 'Link').length, 2);
    const brand = all.find(n => n.attrs.className === 'service-wordmark');
    assert.equal(brand.type, 'h2');
    assert.equal(brand.attrs.dir, 'ltr');
    assert.equal(brand.attrs['aria-hidden'], undefined);
    assert.equal(text(brand), 'Netflix');
});
test('duplicate content types retain distinguishing catalog labels and every route', () => {
    const data = [addon([catalog('Netflix'), catalog('Netflix Popular'), catalog('Netflix', 'series')])];
    const card = nodes(harness(data).tree).find(n => n.type === 'section');
    assert.deepEqual(nodes(card).filter(n => n.attrs.className === 'catalog-name').map(text), ['Netflix', 'Netflix Popular']);
    assert.deepEqual(nodes(card).filter(n => n.type === 'Link').map(n => n.attrs.to), getServiceCatalogs(data)[0].catalogs.map(c => c.path));
});
test('different catalog sources remain visible and distinguish identical link names', () => {
    const second = addon([catalog()], { transportUrl: 'https://other.example.invalid/manifest.json', manifest: { name: 'Second fixture', catalogs: [catalog()] } });
    const card = nodes(harness([addon([catalog()]), second]).tree).find(n => n.type === 'section');
    assert.equal(nodes(card).some(n => n.attrs.className === 'shared-source'), false);
    const sources = nodes(card).filter(n => n.attrs.className === 'catalog-source').map(text);
    assert.deepEqual(sources, ['Catalog source: Fixture catalog', 'Catalog source: Second fixture']);
    const labels = nodes(card).filter(n => n.type === 'Link').map(n => n.attrs['aria-label']);
    assert.equal(new Set(labels).size, 2);
    assert.match(labels[1], /Second fixture/);
});
test('full provenance is collapsed by default without concealing the short access and ranking caveats', () => {
    for (const language of ['en', 'ar-SA']) {
        const h = harness([addon([catalog()])], '', language), copy = servicesCopy(language);
        const details = nodes(h.tree).find(n => n.type === 'details');
        assert.equal(details.attrs.open, undefined);
        assert.equal(nodes(details).find(n => n.type === 'summary').children[0], copy.aboutCatalogs);
        assert.ok(text(details).includes(copy.notice));
        assert.ok(text(details).includes(copy.interestNote));
        const outside = nodes(h.tree).filter(n => n.type === 'p').filter(n => !nodes(details).includes(n));
        assert.ok(outside.some(n => text(n) === copy.accessBrief));
        assert.ok(outside.some(n => text(n) === copy.interestBrief));
    }
});
test('A–Z view removes interest scores and keeps the alphabetical explanation', () => {
    const h = harness([addon([catalog()])], 'order=az');
    assert.equal(nodes(h.tree).some(n => n.attrs.className === 'interest-score'), false);
    assert.equal(nodes(h.tree).some(n => n.attrs.className === 'ranking-caption'), false);
    assert.ok(text(h.tree).includes(servicesCopy('en').order));
});

test('singleton qualified catalogs keep their visible scope while plain service aliases stay compact', () => {
    const h = harness([addon([catalog('Netflix Popular'), catalog('Apple TV+')])]);
    const labels = nodes(h.tree).filter(n => n.attrs.className === 'catalog-name').map(text);
    assert.deepEqual(labels, ['Netflix Popular']);
    const qualified = nodes(h.tree).find(n => n.type === 'Link' && n.attrs['aria-label']?.includes('Netflix Popular'));
    assert.match(text(qualified), /Netflix Popular/);
});


test('local text headings identify every configured service despite legacy UI locale signals', () => {
    const labels = ['Netflix', 'Prime Video', 'Disney+', 'Apple TV+', 'HBO', 'HBO Max', 'Hulu', 'MUBI', 'Paramount+', 'Peacock', 'Peacock Premium', 'Crunchyroll', 'Shahid', 'STARZ', 'STARZPLAY'];
    const data = [addon(labels.map(name => catalog(name)))];
    for (const language of ['en', 'ar-SA']) {
        const tree = harness(data, '', language).tree;
        const all = nodes(tree);
        const cards = all.filter(n => n.type === 'section');
        assert.equal(cards.length, labels.length);
        assert.deepEqual(cards.map(card => nodes(card).find(n => n.type === 'h2')).map(text).sort(), getServiceCatalogs(data).map(g => g.name).sort());
        assert.equal(all.some(n => n.type === 'iframe' || (n.type === 'img' && /^(?:https?:)?\/\//.test(n.attrs.src))), false, 'no third-party logo loads or tracking');
        assert.equal(all.some(n => n.type === 'h1'), false, 'the real navigation shell owns the only page heading');
        assert.ok(text(tree).includes(servicesCopy(language).brandNotice));
        for (const card of cards) {
            assert.equal(nodes(card).find(n => n.attrs.className === 'catalog-count').children[0], servicesCopy(language).catalogCount(1));
            const headings = nodes(card).filter(n => n.type === 'h2');
            assert.equal(headings.length, 1);
            assert.equal(headings[0].attrs.id, card.attrs['aria-labelledby']);
            assert.ok(text(headings[0]).trim().length > 0);
            assert.equal(nodes(card).some(n => ['img', 'svg', 'picture', 'object', 'embed', 'iframe'].includes(n.type)), false,
                'catalog headings use accessible text without third-party artwork');
        }
    }
});
test('brand catalog counts update with filters and do not imply title counts or subscription status', () => {
    const h = harness([addon([catalog('Netflix'), catalog('Netflix', 'series')])]);
    const count = () => nodes(h.tree).find(n => n.attrs.className === 'catalog-count').children[0];
    assert.equal(count(), '2 catalogs');
    h.select('movie'); assert.equal(count(), '1 catalog');
    h.back(); assert.equal(count(), '2 catalogs');
    assert.ok(text(h.tree).includes(servicesCopy('en').accessBrief));
});
