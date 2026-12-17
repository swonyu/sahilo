const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { readingQuery, booksRoute, mangaRoute, mangaSearchRoute, validMangaResults, startReadingSearch } = require('../src/routes/Search/unifiedSearch');
const { getInitialReaderRoute } = require('../src/routes/Manga/frameBridge');
const { createSearchResultsHarness } = require('./helpers/searchResultsHarness.cjs');

const manga = { source: 'mangaupdates', page: 1, hasNextPage: false, items: [{ id: 'mu-1', title: 'عنوان & title', kind: 'Manga' }] };
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('catalogue links retain Unicode queries and use the existing Manga bridge', () => {
    const query = 'العربية & science?';
    assert.equal(new URLSearchParams(booksRoute(query).split('?')[1]).get('q'), query);
    const route = getInitialReaderRoute(mangaSearchRoute(query).slice('#/manga'.length));
    assert.equal(new URLSearchParams(route.slice(route.indexOf('?') + 1)).get('q'), query);
    assert.equal(getInitialReaderRoute(mangaRoute('/title/mu-1').slice('#/manga'.length)), '/title/mu-1');
    assert.equal(readingQuery(' \u0000title\n '), 'title');
    assert.equal(readingQuery('a'.repeat(100)).length, 80);
});

test('public Manga results reject malformed, duplicate and over-limit payloads', () => {
    assert.equal(validMangaResults(manga), true);
    for (const bad of [{ ...manga, source: 'private-library' }, { ...manga, page: 2 },
        { ...manga, items: [manga.items[0], manga.items[0]] },
        { ...manga, items: [{ ...manga.items[0], id: '../reader/private' }] },
        { ...manga, items: [{ ...manga.items[0], title: '<'.repeat(201) }] },
        { ...manga, items: Array.from({ length: 26 }, (_, i) => ({ ...manga.items[0], id: `mu-${i + 1}` })) }]) {
        assert.equal(validMangaResults(bad), false);
    }
});

test('Manga search uses only its authenticated bounded catalogue endpoint', async () => {
    let call;
    const request = startReadingSearch('manga', 'العربية & title', { fetchImpl: async (url, options) => { call = { url, options }; return response(manga); } });
    assert.deepEqual(await request.promise, manga);
    assert.equal(call.url.split('?')[0], '/manga/api/search');
    assert.equal(new URLSearchParams(call.url.split('?')[1]).get('q'), 'العربية & title');
    assert.equal(call.options.credentials, 'same-origin'); assert.equal(call.options.cache, 'no-store');
    const oversized = startReadingSearch('manga', 'book', { fetchImpl: async () => new Response('x'.repeat(768 * 1024 + 1)) });
    await assert.rejects(oversized.promise, /catalog_oversized/);
    const malformed = startReadingSearch('manga', 'book', { fetchImpl: async () => response({ items: [] }) });
    await assert.rejects(malformed.promise, /catalog_invalid/);
});

test('catalogue requests cancel late responses and report authentication expiry', async () => {
    let answer, expired = 0;
    const request = startReadingSearch('manga', 'book', { fetchImpl: () => new Promise(resolve => { answer = resolve; }) });
    await flush(); request.cancel(); answer(response(manga));
    assert.equal(await request.promise, null);
    const denied = startReadingSearch('manga', 'book', { fetchImpl: async () => response({}, 401), onSessionExpired: () => expired++ });
    await assert.rejects(denied.promise, /session_expired/); assert.equal(expired, 1);
});

test('Books search reuses its catalogue validation and query bounds', async () => {
    const snapshot = require('../../gateway/integrations/data/doab-books.json');
    const book = snapshot.books[0];
    const body = { books: [{ ...book, accessType: 'open_access_pdf', readUrl: `/books/api/pdf/${book.id}`, downloadUrl: `/books/api/pdf/${book.id}?download=1` }],
        total: 1, page: 1, pageSize: 24, pages: 1, catalogTotal: 1, sourceCounts: { obp: 0, doab: 1 },
        snapshot: { source: 'DOAB', fetchedAt: snapshot.fetchedAt, metadataLicense: snapshot.metadataLicense } };
    let url;
    const request = startReadingSearch('books', 'b'.repeat(90), { fetchImpl: async value => { url = value; return response(body); } });
    assert.equal((await request.promise).books[0].id, book.id);
    assert.match(url, /^\/books\/api\/browse\?/); assert.equal(new URLSearchParams(url.split('?')[1]).get('q').length, 80);
    const bad = startReadingSearch('books', 'book', { fetchImpl: async () => response({ ...body, books: [{ ...body.books[0], readUrl: 'https://unreviewed.invalid' }] }) });
    await assert.rejects(bad.promise, /catalog_invalid/);
});

test('unified Books search opens pinned classics in a mock installation', async () => {
    const { installedBookResponse } = await import('./fixtures/books.mjs');
    for (const [query, id] of [['The Republic', 'pg-1497'], ['The Time Machine', 'pg-35'], ['The Tao Teh King', 'pg-216'], ['The Food of the Gods', 'pg-11696']]) {
        const request = startReadingSearch('books', query, { fetchImpl: async url => {
            const parsed = new URL(url, 'https://fixture.invalid');
            assert.equal(parsed.pathname, '/books/api/browse');
            assert.equal(parsed.searchParams.get('q'), query);
            return response(installedBookResponse(query));
        } });
        const data = await request.promise;
        const book = data.books.find(item => item.id === id);
        assert.ok(book, `${query} must be discoverable in the installed catalogue fixture`);
        assert.equal(book.providerId, 'gutenberg');
        assert.equal(book.readUrl, `/books/api/classics/${id}/text`);
        assert.equal(book.downloadUrl, null);
        assert.equal(data.sourceCounts.gutenberg, 31);
    }
});

test('unified Books search advertises OpenIntro support and opens the exact mocked edition', async () => {
    const { installedBookResponse } = await import('./fixtures/books.mjs');
    const request = startReadingSearch('books', 'OpenIntro Statistics', { fetchImpl: async (url, options) => {
        assert.equal(options.headers['X-Streamio-Book-Sources'], 'openintro');
        const parsed = new URL(url, 'https://fixture.invalid');
        assert.equal(parsed.searchParams.get('q'), 'OpenIntro Statistics');
        return response(installedBookResponse('OpenIntro Statistics', true));
    } });
    const data = await request.promise;
    assert.equal(data.books[0].id, 'openintro-os4-screenreader');
    assert.equal(data.books[0].providerId, 'openintro');
    assert.equal(data.books[0].readUrl, '/books/api/pdf/openintro-os4-screenreader');
    assert.equal(data.sourceCounts.gutenberg, 31); assert.equal(data.sourceCounts.openintro, 1);
});

function sectionHarness() {
    let account = 'A', refreshing = false, slots = [], cursor = 0, effects = [], props = { type: 'manga', query: 'old', identity: 'A', onSessionExpired: () => expired++ }, expired = 0;
    const calls = [];
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: 'fragment',
        useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { value: initial }; return [slots[i].value, value => { slots[i].value = typeof value === 'function' ? value(slots[i].value) : value; }]; },
        useEffect(fn, deps) { const i = cursor++; const old = slots[i]; if (!old || deps.some((v, n) => v !== old.deps[n])) effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
    };
    const filename = require.resolve('../src/routes/Search/ReadingResults');
    const source = babel.transformSync(fs.readFileSync(filename, 'utf8') + '\nmodule.exports = ReadingSection;', { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
    const mod = { exports: {} };
    vm.runInNewContext(source, { module: mod, require(name) {
        if (name === 'react') return react;
        if (name === 'prop-types') return require('prop-types');
        if (name === '../Books/booksBrowse') return require('../src/routes/Books/booksBrowse');
        if (name === '../Books/BookCover') return 'BookCover';
        if (name === '../../common/workspaceAccessRequest') return { peekWorkspaceAccess: () => refreshing ? null : { accountId: account },
            getWorkspaceAccess: async () => ({ accountId: account }), clearWorkspaceAccess() {} };
        if (name === './styles') return new Proxy({}, { get: (_, key) => key });
        if (name === './unifiedSearch') return { booksRoute, mangaRoute, mangaSearchRoute, startReadingSearch(type, query, callbacks) {
            let resolve, reject; const signal = { aborted: false };
            const call = { type, query, callbacks, signal, promise: new Promise((yes, no) => { resolve = yes; reject = no; }), cancel() { signal.aborted = true; }, answer: data => resolve(data), fail: () => reject(Error('provider failure')) };
            calls.push(call); return call;
        } };
        throw Error(name);
    } }, { filename });
    return { calls, get expired() { return expired; }, setAccount(value) { account = value; }, setRefreshing(value) { refreshing = value; },
        render(next) { props = { ...props, ...next }; cursor = 0; effects = []; const tree = mod.exports(props); effects.forEach(fn => fn()); return tree; },
        unmount() { slots.forEach(slot => slot?.cleanup?.()); },
    };
}
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...tree.children.flat(Infinity).flatMap(nodes)];
const text = tree => tree && typeof tree === 'object' ? tree.children.flat(Infinity).map(text).join(' ') : String(tree || '');

test('reading UI retains independent errors, retries, empty states and honest catalogue links', async () => {
    const h = sectionHarness(); h.render(); h.calls[0].fail(); await flush();
    let tree = h.render(); assert.match(text(tree), /unavailable right now/);
    nodes(tree).find(node => node.type === 'button').props.onClick(); h.render();
    assert.equal(h.calls[0].signal.aborted, true); assert.equal(h.calls.length, 2);
    h.calls[1].answer({ ...manga, items: [] }); await flush(); assert.match(text(h.render()), /No\s+manga\s+matched/);
    h.render({ query: 'new' }); h.calls[2].answer(manga); await flush(); tree = h.render();
    assert.match(text(tree), /Title & reading options/); assert.doesNotMatch(text(tree), /Read now|Offline|Download/);
    assert.equal(nodes(tree).find(node => node.props.className === 'reading-result').props.href, mangaRoute('/title/mu-1'));
    assert.ok(nodes(tree).some(node => node.type === 'strong' && node.props.dir === 'auto'));
    h.unmount();
});

test('stale query and account responses cannot populate reading results or expire a new account', async () => {
    const h = sectionHarness(); h.render(); h.render({ query: 'new' });
    assert.equal(h.calls[0].signal.aborted, true); h.calls[0].answer(manga); await flush();
    assert.doesNotMatch(text(h.render()), /عنوان/);
    h.setAccount('B'); h.calls[1].callbacks.onSessionExpired(); h.calls[1].answer(manga); await flush();
    assert.equal(h.expired, 0); assert.doesNotMatch(text(h.render()), /عنوان/); h.unmount();
});

test('a same-account workspace refresh does not discard catalogue results forever', async () => {
    const h = sectionHarness(); h.render(); h.setRefreshing(true); h.calls[0].answer(manga); await flush();
    assert.match(text(h.render()), /عنوان/); h.unmount();
});

test('content-type links preserve the query and reading-only filters do not render video placeholders', async t => {
    const h = await createSearchResultsHarness({ accountId: 'A' }); t.after(h.dispose);
    const html = h.beginQuery(new URLSearchParams({ search: 'العربية & title', type: 'books' }));
    assert.match(html, /aria-label="Search content type"/);
    assert.match(html, /type=books" aria-current="page"/);
    assert.doesNotMatch(html, /data-loading-row|data-result-row/);
    assert.deepEqual(h.action().args.args.extra, [['search', 'العربية & title']]);
});

test('reading-only searches make no new video catalogue requests across pending video transitions', async t => {
    const h = await createSearchResultsHarness({ accountId: 'A' }); t.after(h.dispose);
    const requests = () => h.requests.filter(item => item.catalog).length;
    for (const type of ['books', 'manga']) {
        h.beginQuery(new URLSearchParams({ search: `عنوان ${type}`, type }));
        await flush();
        assert.equal(requests(), 0, 'Preparing the core model must not fetch hidden video catalogues');
    }

    h.setResponse('hold');
    h.beginQuery(new URLSearchParams({ search: 'previous-video', type: 'video' }));
    h.loadRange({ start: 0, end: 0 });
    await h.waitFor(state => state.catalogs[0].content?.type === 'Loading');
    await flush();
    const previousRequests = requests();
    assert.ok(previousRequests > 0);

    for (const type of ['books', 'manga']) {
        const query = `new ${type} العربية`;
        const html = h.beginQuery(new URLSearchParams({ search: query, type }));
        h.releaseResponses(); await flush();
        assert.equal(requests(), previousRequests, 'Changing the reading query must not send it to video add-ons');
        assert.deepEqual(h.state().selected.extra, [['search', query]]);
        assert.ok(h.state().catalogs.every(catalog => catalog.content === null), 'Old video responses must not populate the new query');
        assert.doesNotMatch(html, /data-loading-row|data-result-row/);
        assert.ok(html.includes(query));
    }

    h.setResponse('ready');
    const html = h.beginQuery(new URLSearchParams({ search: 'new manga العربية', type: 'video' }));
    assert.match(html, /data-loading-row/);
    h.loadRange({ start: 0, end: 0 });
    await h.waitFor(state => state.catalogs[0].content?.type === 'Ready');
    assert.ok(requests() > previousRequests, 'Returning to video must still load its visible catalogue rows');
    assert.match(h.render(), /Synthetic matching title/);
});

test('Books deep links initialize the catalogue query and replace the reader boundary on hash changes', async () => {
    const filename = require.resolve('../src/routes/Books/Books.js');
    const ast = babel.parseSync(fs.readFileSync(filename, 'utf8'), { configFile: false, babelrc: false, parserOpts: { plugins: ['jsx'] } });
    ast.program.body = ast.program.body.filter(node => node.type === 'VariableDeclaration' &&
        node.declarations.some(item => ['routeHash', 'Books'].includes(item.id.name)));
    const source = babel.transformFromAstSync(ast, undefined, { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
    let cursor = 0, effects = [], slots = [];
    const listeners = new Map();
    const window = { location: { hash: booksRoute('عنوان & book') },
        addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) };
    const React = { createElement: (type, props) => ({ type, props }), useCallback: fn => fn,
        useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
            return [slots[i].value, value => { slots[i].value = typeof value === 'function' ? value(slots[i].value) : value; }]; },
        useEffect(fn, deps) { const i = cursor++; const old = slots[i];
            if (!old || deps.some((v, n) => v !== old.deps[n])) effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
    };
    const module = { exports: {} };
    vm.runInNewContext(source + '\nmodule.exports = Books;', { React, window, module, URLSearchParams,
        catalogueId: require('../src/routes/Books/booksBrowse').catalogueId, validShelfId: require('../src/routes/Books/booksRecent').validShelfId,
        readPassage: require('../src/routes/Books/readingToolsModel').readPassage,
        BooksAuthenticated: 'BooksAuthenticated', useWorkspaceAccess: () => ({ accountId: 'A' }),
        useTranslation: () => ({ i18n: { language: 'en' } }), booksCopy: () => ({}),
        getWorkspaceAccess: async () => ({ accountId: 'A' }), clearWorkspaceAccess() {},
    }, { filename });
    const render = () => { cursor = 0; effects = []; const result = module.exports(); effects.forEach(fn => fn()); return result; };
    let tree = render(); await flush();
    assert.equal(tree.type, 'BooksAuthenticated'); assert.equal(tree.props.initialQuery, 'عنوان & book');
    const oldKey = tree.props.key;
    window.location.hash = '#/books?q=%00' + 'z'.repeat(100); listeners.get('hashchange')(); tree = render();
    assert.equal(tree.props.initialQuery, 'z'.repeat(80)); assert.notEqual(tree.props.key, oldKey);
    window.location.hash = '#/books'; listeners.get('hashchange')(); tree = render();
    assert.equal(tree.props.initialQuery, ''); assert.equal(tree.props.editionId, '');
    window.location.hash = '#/books?edition=pg-35&mode=read'; listeners.get('hashchange')(); tree = render();
    assert.equal(tree.props.editionId, 'pg-35'); assert.equal(tree.props.editionMode, 'read');
    const { createPassage } = require('../src/routes/Books/readingToolsModel');
    const packet = createPassage({ title: 'The Time Machine', bookId: 'pg-35', section: 1, anchor: 'the time traveller was expounding' });
    window.location.hash = '#/books?passage=' + encodeURIComponent(JSON.stringify(packet));
    listeners.get('hashchange')(); tree = render();
    assert.equal(tree.props.initialQuery, 'The Time Machine');
    assert.deepEqual(JSON.parse(tree.props.initialPassage), packet);
    window.location.hash = '#/books?passage=%7Bbad';
    listeners.get('hashchange')(); tree = render();
    assert.equal(tree.props.initialPassage, '');
    slots.forEach(slot => slot?.cleanup?.()); assert.equal(listeners.size, 0);
});
