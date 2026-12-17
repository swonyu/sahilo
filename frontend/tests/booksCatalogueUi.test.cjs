const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const filename = require.resolve('../src/routes/Books/Books.js');
const source = babel.transformSync(fs.readFileSync(filename, 'utf8').replace("React.lazy(() => import('./PdfReader'))", "React.lazy(() => null)"), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename }).code;
const snapshot = require('../../gateway/integrations/data/doab-books.json');
function pagePayload(page = 1, total = 1500) {
    return { books: snapshot.books.slice((page - 1) * 24, Math.min(page * 24, total)).map((book) => ({ ...book, accessType: 'open_access_pdf', readUrl: `/books/api/pdf/${book.id}`, downloadUrl: `/books/api/pdf/${book.id}?download=1` })), total, page, pageSize: 24, pages: Math.ceil(total / 24), catalogTotal: 1504, sourceCounts: { obp: 4, doab: 1500 }, snapshot: { source: 'DOAB', fetchedAt: snapshot.fetchedAt, metadataLicense: snapshot.metadataLicense } };
}
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
function harness({ language = 'en', transport, downloadError, discover = false, editionId = '', editionMode = '' } = {}) {
    let slots = [], cursor = 0, pending = [], component, tree, expired = 0;
    const calls = [], downloads = [], clicks = [];
    const document = { body: {}, activeElement: null, createElement() { return { click() { clicks.push(this.download); } }; } };
    const react = { Fragment: 'Fragment', Suspense: 'Suspense', createElement: (type, props, ...children) => ({ type, props: props || {}, children }), lazy: (loader) => loader.toString().includes('ScanReader') ? 'ScanReader' : 'PdfReader',
        useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, (next) => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }]; },
        useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
        useCallback(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((d, n) => d !== slots[i].deps[n])) slots[i] = { fn, deps }; return slots[i].fn; },
        useEffect(fn, deps) { const i = cursor++; const old = slots[i]; if (!old || deps.some((d, n) => d !== old.deps[n])) { pending.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); } },
    };
    const shelfFilename = require.resolve('../src/routes/Books/ArabicBooksShelf');
    const shelfSource = babel.transformSync(fs.readFileSync(shelfFilename, 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename: shelfFilename }).code;
    const mod = { exports: {} };
    const onSessionExpired = () => { expired++; };
    const fetchImpl = (url, options) => {
        calls.push({ url, options });
        if (url === '/books/api/trending') return Promise.resolve(response({ source: 'Open Library', sourceUrl: 'https://openlibrary.org/trending/daily', period: 'daily', status: 'disabled', stale: false, fetchedAt: null, results: [] }));
        return transport(url, options);
    };
    const requireBooks = (name) => {
        if (name === 'react') return react;
        if (name === 'prop-types') return require('prop-types');
        if (name === './Books.less') return new Proxy({}, { get: (_, key) => key });
        if (name === './booksBrowse') { const actual = require('../src/routes/Books/booksBrowse'); return { ...actual, startBrowseRequest: (options, callbacks) => actual.startBrowseRequest(options, { ...callbacks, fetchImpl }) }; }
        return require('../src/routes/Books/' + name.slice(2));
    };
    const shelf = { exports: {} };
    if (discover) vm.runInNewContext(shelfSource, { module: shelf, require: requireBooks }, { filename: shelfFilename });
    vm.runInNewContext(source, { module: mod, exports: mod.exports, AbortController, URL, URLSearchParams, setTimeout, clearTimeout, fetch: fetchImpl, document, requestAnimationFrame() {}, require(name) {
        if (name === 'react') return react;
        if (name === 'prop-types') return require('prop-types');
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language } }) };
        if (name === 'stremio/components') return { MainNavBars: 'MainNavBars' };
        if (name === '../../common/useWorkspaceAccess') return { default: () => ({ accountId: 'A' }) };
        if (name === '../../common/workspaceAccessRequest') return { getWorkspaceAccess: async () => ({}), clearWorkspaceAccess() {} };
        if (name === '../../translations/readingDiscovery.en.json') return require('../src/translations/readingDiscovery.en.json');
        if (name === '../StoryCompanion/adaptations.json') return require('../src/routes/StoryCompanion/adaptations.json');
        if (name === '../ReadingTorrents/ReadingTorrents') return 'ReadingTorrents';
        if (name === './readingToolsModel') return require('../src/routes/Books/readingToolsModel');
        if (name === './booksClassics') return require('../src/routes/Books/booksClassics');
        if (name === './ClassicShelves') return 'ClassicShelves';
        if (name === './ArabicBooksShelf') return discover ? shelf.exports : 'ArabicBooksShelf';
        if (name === './BookCover') return 'BookCover';
        if (name === './PublisherPreview') return 'PublisherPreview';
        if (name === './DevicePdf') return { PrepareDevicePdf: 'PrepareDevicePdf', DevicePdf: 'DevicePdf' };
        if (name === './booksDownload') return { async fetchPdfBlob(url, options) { downloads.push({ url, options }); if (downloadError) throw downloadError; return new Blob(['%PDF-valid']); } };
        if (name === './booksSearch') { const actual = require('../src/routes/Books/booksSearch'); return { ...actual, startBooksSearchRequest: (url, callbacks) => actual.startBooksSearchRequest(url, { ...callbacks, fetchImpl }) }; }
        return requireBooks(name);
    } }, { filename });
    component = mod.exports().type; slots = []; pending = []; cursor = 0;
    function render() {
        cursor = 0; pending = [];
        tree = component({ identity: 'A', onSessionExpired, editionId, editionMode });
        // The Discover test executes the shelf's real hooks with a stable second slot range.
        const shelfNode = discover && nodes(tree).find((node) => node.type === shelf.exports);
        if (shelfNode) {
            shelfNode.children = [shelf.exports(shelfNode.props)];
        } else if (discover && slots.length > cursor) {
            slots.splice(cursor).forEach((slot) => slot?.cleanup?.());
        }
        const effects = pending; pending = [];
        effects.forEach((run) => run());
        return tree;
    }
    if (!discover && !editionId) find(render(), 'button', 'Browse all books').props.onClick();
    return { render, calls, downloads, clicks, document, get expired() { return expired; }, dispose() { slots.forEach((slot) => slot?.cleanup?.()); }, async flush() { for (let n = 0; n < 5; n++) { await new Promise((resolve) => setTimeout(resolve, 0)); render(); } return tree; } };
}
const nodes = (tree) => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];
const text = (tree) => [tree?.children].flat(Infinity).map((node) => typeof node === 'object' ? text(node) : String(node || '')).join(' ');
const find = (tree, type, label) => nodes(tree).find((node) => node.type === type && (!label || text(node).includes(label)));
const cards = (tree) => nodes(tree).filter((node) => node.type === 'article' && node.props.className === 'book');

test('an installed OpenIntro fixture is source-filtered and opened without changing old-server UI', async () => {
    const { installedBookResponse } = await import('./fixtures/books.mjs');
    const payload = installedBookResponse('OpenIntro', true);
    const h = harness({ transport: async (_url, options) => {
        assert.equal(options.headers['X-Streamio-Book-Sources'], 'openintro');
        return response(payload);
    } });
    try {
        let tree = await h.flush();
        assert.equal(cards(tree).length, 1); assert.match(text(tree), /19,238 books in the catalogue/);
        assert.ok(nodes(tree).some(node => node.type === 'option' && node.props.value === 'openintro'));
        const source = find(find(tree, 'form'), 'label', 'Source').children.find(node => node?.type === 'select');
        source.props.onChange({ target: { value: 'openintro' } }); tree = await h.flush();
        const url = new URL(h.calls.filter(call => call.url.startsWith('/books/api/browse')).at(-1).url, 'https://test.invalid');
        assert.equal(url.searchParams.get('source'), 'openintro');
        const card = cards(tree)[0];
        assert.match(text(card), /OpenIntro.*Complete publisher PDF.*verified local copy/);
        assert.match(text(card), /original screen-reader PDF.*465 pages/);
        assert.match(text(card), /CC BY-SA 3.0 Unported/);
        assert.equal(find(card, 'a', 'Official source').props.href, 'https://www.openintro.org/book/os/');
        find(card, 'button', 'Read').props.onClick(); tree = h.render();
        const reader = find(tree, 'PdfReader'); assert.equal(reader.props.book.id, 'openintro-os4-screenreader');
        assert.equal(reader.props.book.providerId, 'openintro');
    } finally { h.dispose(); }
    const legacy = harness({ transport: async () => response(pagePayload()) });
    try {
        const tree = await legacy.flush(); assert.equal(cards(tree).length, 24);
        assert.equal(nodes(tree).some(node => node.type === 'option' && node.props.value === 'openintro'), false);
    } finally { legacy.dispose(); }
});

for (const providerId of ['doab', 'obp']) test(`publisher archive attribution retains the ${providerId} catalogue link and opens the existing embedded reader`, async () => {
    const payload = pagePayload(1, 1);
    if (providerId === 'obp') Object.assign(payload.books[0], { id: 'obp-0043', providerId, provider: 'Open Book Publishers',
        sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0043', accessType: 'verified_pdf',
        readUrl: '/books/api/pdf/obp-0043', downloadUrl: '/books/api/pdf/obp-0043?download=1' });
    payload.books[0].pdfSource = { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19851061' };
    const h = harness({ transport: async () => response(payload) });
    try {
        let tree = await h.flush();
        const card = cards(tree)[0];
        assert.equal(find(card, 'a', 'PDF: Open Book Publishers').props.href, payload.books[0].pdfSource.url);
        assert.equal(find(card, 'a', 'Official source').props.href, payload.books[0].sourceUrl);
        find(card, 'button', 'Read').props.onClick(); tree = await h.flush();
        const reader = nodes(tree).find(node => node.type === 'PdfReader');
        assert.equal(reader.props.book.id, payload.books[0].id);
        assert.equal(reader.props.book.pdfSource.url, payload.books[0].pdfSource.url);
    } finally { h.dispose(); }
});

test('unverified historical publisher edition keeps its source without offering Read or download', async () => {
    const payload = pagePayload(1, 1);
    Object.assign(payload.books[0], { id: 'obp-0109', providerId: 'obp', provider: 'Open Book Publishers',
        sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0109', accessType: 'metadata_only',
        availability: 'source_unverified', readUrl: null, downloadUrl: null });
    const h = harness({ transport: async () => response(payload) });
    try {
        const tree = await h.flush();
        assert.equal(cards(tree).length, 1);
        const card = cards(tree)[0];
        assert.equal(find(card, 'button', 'Read'), undefined);
        assert.equal(find(card, 'button', 'Download'), undefined);
        assert.equal(find(card, 'a', 'Official source').props.href, payload.books[0].sourceUrl);
        assert.equal(nodes(tree).some(node => node.type === 'PdfReader'), false);
        assert.match(text(card), /Metadata/);
    } finally { h.dispose(); }
});

test('actual Books paginates only 24 cards, searches its catalogue and resets every filter to page one', async () => {
    const h = harness({ transport: async (url) => response(pagePayload(Number(new URL(url, 'https://test.invalid').searchParams.get('page')) || 1)) });
    try {
        h.render(); let tree = await h.flush();
        assert.equal(nodes(tree).filter((node) => node.type === 'h1').length, 0, 'shared navigation owns the page heading');
        assert.equal(cards(tree).length, 24); assert.match(text(tree), /1,504 books in the catalogue/); assert.equal(find(tree, 'button', 'Previous page').props.disabled, true);
        find(tree, 'button', 'Next page').props.onClick(); tree = await h.flush();
        assert.match(text(tree), /Page 2 of 63/); assert.equal(cards(tree).length, 24);
        const searchInput = nodes(tree).find((node) => node.props.id === 'books-search'); searchInput.props.onChange({ target: { value: 'Architecture' } });
        tree = await h.flush();
        let url = new URL(h.calls.filter((call) => call.url.startsWith('/books/api/browse')).at(-1).url, 'https://test.invalid');
        assert.equal(url.searchParams.get('page'), '1'); assert.equal(url.searchParams.get('q'), 'Architecture');
        assert.equal(h.calls.some((call) => call.url.startsWith('/books/api/search')), false);
        for (const [label, value, parameter] of [['Search in', 'author', 'field'], ['Language', 'ar', 'language'], ['Format', 'pdf', 'format'], ['Source', 'doab', 'source']]) {
            find(tree, 'button', 'Next page').props.onClick(); tree = await h.flush();
            find(find(tree, 'form'), 'label', label).children.find((node) => node?.type === 'select').props.onChange({ target: { value } }); tree = await h.flush();
            url = new URL(h.calls.filter((call) => call.url.startsWith('/books/api/browse')).at(-1).url, 'https://test.invalid');
            assert.equal(url.searchParams.get('page'), '1'); assert.equal(url.searchParams.get(parameter), value);
        }
    } finally { h.dispose(); }
});

test('remote source failure leaves local catalogue visible and Arabic PDF read action uses reader boundary', async () => {
    const h = harness({ language: 'ar', transport: async (url) => url.startsWith('/books/api/search') ? response({}, 503) : response(pagePayload()) });
    try {
        h.render(); let tree = await h.flush();
        assert.equal(nodes(tree).find((node) => node.props.className === 'books').props.dir, 'rtl');
        nodes(tree).find((node) => node.props.id === 'books-search').props.onChange({ target: { value: 'كتاب' } }); tree = await h.flush();
        find(tree, 'button', 'ابحث في مصادر أخرى').props.onClick(); tree = await h.flush();
        assert.equal(cards(tree).length, 24); assert.match(text(tree), /تعذّر الوصول إلى بعض الفهارس/);
        assert.equal(nodes(tree).find((node) => node.type === 'option' && node.props.value === 'openlibrary').props.disabled, true);
        const firstCard = cards(tree)[0]; find(firstCard, 'button').props.onClick(); tree = h.render();
        const reader = find(tree, 'PdfReader'); assert.equal(reader.props.book.accessType, 'open_access_pdf'); assert.match(reader.props.key, /:A$/);
    } finally { h.dispose(); }
});

test('late browse response after a filter change stays hidden and unmount aborts pending account request', async () => {
    const pending = [];
    const h = harness({ transport: (url, options) => new Promise((resolve) => pending.push({ url, options, resolve })) });
    try {
        let tree = h.render(); await h.flush(); assert.equal(pending.length, 1);
        nodes(tree).find((node) => node.props.id === 'books-search').props.onChange({ target: { value: 'new' } }); tree = await h.flush();
        assert.equal(pending[0].options.signal.aborted, true); pending[1].resolve(response(pagePayload())); tree = await h.flush(); assert.equal(cards(tree).length, 24);
        pending[0].resolve(response({}, 401)); tree = await h.flush(); assert.equal(h.expired, 0); assert.equal(cards(tree).length, 24);
        nodes(tree).find((node) => node.props.id === 'books-search').props.onChange({ target: { value: 'pending' } }); await h.flush(); h.dispose();
        assert.equal(pending[2].options.signal.aborted, true); pending[2].resolve(response({}, 401)); await h.flush(); assert.equal(h.expired, 0);
    } finally { h.dispose(); }
});

test('DOAB Download action uses the bounded authenticated in-app PDF flow', async () => {
    const h = harness({ transport: async () => response(pagePayload()) });
    try {
        h.render(); const tree = await h.flush();
        const download = nodes(cards(tree)[0]).find((node) => node.type === 'button' && node.props['aria-label']?.startsWith('Download PDF:'));
        let prevented = false; await download.props.onClick({ preventDefault() { prevented = true; } });
        await h.flush();
        assert.equal(prevented, true); assert.equal(h.downloads.length, 1); assert.equal(h.downloads[0].url, pagePayload().books[0].downloadUrl);
        assert.equal(h.downloads[0].options.maximum, 64 * 1024 * 1024); assert.equal(h.downloads[0].options.signal.aborted, false);
        assert.deepEqual(h.clicks, [pagePayload().books[0].id + '.pdf']);
    } finally { h.dispose(); }
});

test('source Retry-After disables the same book download and keeps other titles actionable', async () => {
    const h = harness({ transport: async () => response(pagePayload()), downloadError: Object.assign(new Error('provider_busy'), { status: 503, retryAfterSeconds: 120 }) });
    const downloadButton = (card) => nodes(card).find((node) => node.type === 'button' && node.props['aria-label']?.startsWith('Download PDF:'));
    try {
        h.render(); let tree = await h.flush();
        await downloadButton(cards(tree)[0]).props.onClick({ preventDefault() {} });
        tree = await h.flush();
        assert.match(text(tree), /temporarily unavailable. Try again in 2 minutes/);
        assert.equal(downloadButton(cards(tree)[0]).props.disabled, true);
        assert.equal(downloadButton(cards(tree)[1]).props.disabled, false);
        await downloadButton(cards(tree)[0]).props.onClick({ preventDefault() {} });
        assert.equal(h.downloads.length, 1);
    } finally { h.dispose(); }
});

// Keep the visible action outside Details while retaining the existing reader boundary.
test('readable cards open inside Streamio and metadata cards expand details without leaving', async () => {
    const payload = pagePayload();
    const metadata = { id: 'ia-metadata', providerId: 'internetarchive', provider: 'Internet Archive', accessType: 'metadata_only', title: 'Metadata record', authors: 'An author', language: 'en', sourceUrl: 'https://archive.org/details/metadata-record' };
    const remotePayload = { results: [metadata], sources: { internetarchive: 'ok', librivox: 'empty', openlibrary: 'not_enabled' } };
    assert.equal(require('../src/routes/Books/booksBrowse').validBrowsePayload(payload), true);
    assert.equal(require('../src/routes/Books/booksPolicy').validRemoteBookResults(remotePayload.results), true);
    const h = harness({ transport: async (url) => response(url.startsWith('/books/api/search') ? remotePayload : payload) });
    try {
        h.render(); let tree = await h.flush();
        assert.equal(cards(tree).length, 24);
        nodes(tree).find((node) => node.props.id === 'books-search').props.onChange({ target: { value: 'Metadata' } });
        tree = await h.flush();
        find(tree, 'button', 'Search other sources').props.onClick();
        tree = await h.flush();
        assert.equal(cards(tree).length, 25);
        assert.equal(h.calls.some((call) => call.url.startsWith('/books/api/search?')), true);
        const pdfCard = cards(tree)[0];
        const metadataCard = cards(tree).find((card) => text(card).includes(metadata.title));
        const pdfAction = nodes(pdfCard).find((node) => node?.props?.className === 'read-action');
        const sourceAction = nodes(metadataCard).find((node) => node?.props?.className === 'details-action');
        assert.equal(pdfAction.type, 'button'); assert.equal(text(pdfAction), 'Read');
        assert.equal(sourceAction.type, 'button'); assert.equal(text(sourceAction), 'Details & source');
        assert.equal(sourceAction.props.href, undefined);
        let focused = false;
        const details = { open: false, querySelector(selector) { assert.equal(selector, 'summary'); return { focus() { focused = true; } }; } };
        sourceAction.props.onClick({ currentTarget: { closest(selector) { assert.equal(selector, 'article'); return { querySelector: () => details }; } } });
        assert.equal(details.open, true); assert.equal(focused, true);
        assert.equal(find(h.render(), 'PdfReader'), undefined);
        const official = nodes(metadataCard).find(node => node.type === 'a' && node.props.href === metadata.sourceUrl);
        assert.equal(official.props.rel, 'noopener noreferrer');
        pdfAction.props.onClick();
        const reader = find(h.render(), 'PdfReader');
        assert.equal(reader.props.book.id, payload.books[0].id);
        assert.equal(reader.props.book.accessType, 'open_access_pdf');
        assert.match(reader.props.key, /:A$/);
    } finally { h.dispose(); }
});

test('Discover fetches a bounded Arabic shelf, browses the ACO source and opens its scan without a download action', async () => {
    const acoPayload = pagePayload();
    const titles = Array.from({ length: 24 }, (_, index) => {
        const identifier = `nyu_aco${String(index + 1).padStart(6, '0')}`;
        return {
            id: `aco-${identifier}`, providerId: 'aco', provider: 'Arabic Collections Online', accessType: 'public_scan',
            availability: 'source_listed_scan', languageCode: 'ar', language: 'Arabic', title: `كتاب ${index + 1}`,
            description: '', authors: 'المؤلف', format: 'Scan', rightsNote: 'Source assessment.',
            coverUrl: `https://sites.dlib.nyu.edu/viewer/api/image/books/${identifier}/1/full/!400,400/0/default.jpg`,
            sourceUrl: `https://sites.dlib.nyu.edu/viewer/books/${identifier}/1`,
            readUrl: `/books/api/aco/aco-${identifier}/manifest`, downloadUrl: null,
            license: { label: 'Public domain assessment by source', url: 'https://aco.dlib.nyu.edu/about' },
        };
    });
    Object.assign(acoPayload, {
        books: titles, total: 24, pages: 1, catalogTotal: 1528, sourceCounts: { obp: 4, doab: 1500, aco: 24 },
        additionalSnapshots: { aco: {
            source: 'Arabic Collections Online', fetchedAt: '2026-11-13T00:00:00Z',
            metadataNote: 'Edition metadata from the source.', contentChecks: 'Pages checked when opened.',
        } },
    });
    const h = harness({ discover: true, transport: async (url) => new URL(url, 'https://test.invalid').searchParams.get('source') === 'aco' ? response(acoPayload) : response(pagePayload()) });
    try {
        h.render(); let tree = await h.flush();
        assert.equal(cards(tree).length, 12);
        const jarir = nodes(tree).find((node) => node.props['aria-labelledby'] === 'books-jarir');
        assert.equal(jarir.type, 'details'); assert.equal(jarir.props.open, undefined);
        const links = nodes(jarir).filter((node) => node.type === 'a');
        assert.equal(links.length, 4);
        assert.equal(links[0].props.href, 'https://www.jarir.com/arabic-books-21059.html');
        assert.ok(links.every((link) => link.props.target === '_blank' && link.props.rel === 'noopener noreferrer'));

        find(tree, 'button', 'Browse Arabic books').props.onClick();
        tree = await h.flush();
        const lastBrowse = new URL(h.calls.filter((call) => call.url.startsWith('/books/api/browse')).at(-1).url, 'https://test.invalid');
        assert.equal(lastBrowse.searchParams.get('source'), 'aco');
        assert.equal(lastBrowse.searchParams.get('page'), '1');
        assert.equal(lastBrowse.searchParams.get('language'), 'all');
        assert.match(text(tree), /Arabic Collections Online catalogue updated Nov 13, 2026/);
        assert.match(text(tree), /Pages checked when opened/);
        assert.equal(cards(tree).length, 24);
        const card = cards(tree)[0];
        assert.equal(find(card, 'h2').props.dir, 'auto');
        assert.equal(find(card, 'button', 'Download'), undefined);
        const read = find(card, 'button', 'Read scan');
        read.props.onClick();
        const reader = find(h.render(), 'ScanReader');
        assert.equal(reader.props.book.id, titles[0].id);
        assert.match(reader.props.key, /:A$/);
        reader.props.onClose();
        assert.equal(cards(h.render()).length, 24);
    } finally { h.dispose(); }
});

test('Scan format keeps its search in the catalogue and sends no external provider request', async () => {
    const h = harness({ transport: async () => response(pagePayload()) });
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find((node) => node.props.id === 'books-search').props.onChange({ target: { value: 'كتاب' } });
        tree = await h.flush();
        const format = find(find(tree, 'form'), 'label', 'Format').children.find((node) => node?.type === 'select');
        format.props.onChange({ target: { value: 'scan' } });
        tree = await h.flush();
        assert.match(text(tree), /Search the Books catalogue for scans/);
        const remote = find(tree, 'button', 'Search other sources');
        assert.equal(remote.props.disabled, true);
        remote.props.onClick();
        await h.flush();
        assert.equal(h.calls.some((call) => call.url.startsWith('/books/api/search')), false);
        const browse = new URL(h.calls.filter((call) => call.url.startsWith('/books/api/browse')).at(-1).url, 'https://test.invalid');
        assert.equal(browse.searchParams.get('format'), 'scan');
        assert.equal(browse.searchParams.get('q'), 'كتاب');
    } finally { h.dispose(); }
});


test('pagination keeps the previous page mounted and labelled while the next page loads', async () => {
    let finish;
    const h = harness({ transport: (url) => new URL(url, 'https://test.invalid').searchParams.get('page') === '2'
        ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(response(pagePayload())) });
    try {
        let tree = await h.flush();
        const firstTitle = pagePayload().books[0].title;
        find(tree, 'button', 'Next page').props.onClick();
        tree = await h.flush();
        assert.equal(cards(tree).length, 24);
        assert.match(text(tree), /Page 1 of 63/);
        assert.ok(text(tree).includes(firstTitle));
        assert.equal(find(tree, 'button', 'Next page').props['aria-disabled'], true);
        find(tree, 'button', 'Next page').props.onClick();
        await h.flush();
        assert.equal(h.calls.filter(call => call.url.includes('page=3')).length, 0);
        finish(response(pagePayload(2))); tree = await h.flush();
        assert.match(text(tree), /Page 2 of 63/);
        assert.ok(!text(tree).includes(firstTitle));
    } finally { h.dispose(); }
});

test('opening a reader keeps browsing mounted and restores its exact action and scroll on close', async () => {
    const h = harness({ transport: async () => response(pagePayload()) });
    try {
        let tree = await h.flush();
        const root = nodes(tree).find(node => node.props.className === 'books');
        const scroller = { scrollTop: 720 };
        if (root.props.ref) root.props.ref.current = scroller;
        const focusCalls = [];
        const action = { isConnected: true, focus: options => focusCalls.push(options) };
        find(cards(tree)[7], 'button', 'Read').props.onClick({ currentTarget: action });
        tree = h.render();
        assert.equal(cards(tree).length, 24, 'browsing is preserved under the native hidden wrapper');
        assert.equal(nodes(tree).some(node => node.type === 'div' && node.props.hidden === true), true);
        scroller.scrollTop = 0;
        find(tree, 'PdfReader').props.onClose();
        tree = h.render();
        assert.equal(nodes(tree).some(node => node.type === 'div' && node.props.hidden === true), false);
        assert.equal(focusCalls.length, 1);
        assert.equal(focusCalls[0].preventScroll, true);
        assert.equal(scroller.scrollTop, 720);
    } finally { h.dispose(); }
});


test('reader close falls back to search when its origin disappeared and unmount performs no restoration', async () => {
    const h = harness({ transport: async () => response(pagePayload()) });
    try {
        let tree = await h.flush();
        const focused = [];
        const search = nodes(tree).find(node => node.props.id === 'books-search');
        search.props.ref.current = { focus: () => focused.push('search') };
        const action = { isConnected: false, focus: () => focused.push('old action') };
        find(cards(tree)[0], 'button', 'Read').props.onClick({ currentTarget: action });
        tree = h.render();
        assert.equal(nodes(tree).some(node => node.type === 'PublisherPreview' || node.type === 'PrepareDevicePdf'), false);
        find(tree, 'PdfReader').props.onClose(); h.render();
        assert.deepEqual(focused, ['search']);
        find(cards(h.render())[0], 'button', 'Read').props.onClick({ currentTarget: action }); h.render();
        h.dispose();
        assert.deepEqual(focused, ['search'], 'account-boundary unmount must not restore the old account focus');
    } finally { h.dispose(); }
});

test('a failed page preserves the labelled previous page and retry focuses completed results', async () => {
    let fail = true;
    const h = harness({ transport: async url => {
        const page = Number(new URL(url, 'https://test.invalid').searchParams.get('page')) || 1;
        return page === 2 && fail ? response({}, 503) : response(pagePayload(page));
    } });
    try {
        let tree = await h.flush();
        find(tree, 'button', 'Next page').props.onClick(); tree = await h.flush();
        assert.equal(cards(tree).length, 24);
        assert.match(text(tree), /Showing page 1.*could not be loaded/);
        assert.equal(nodes(tree).find(node => node.props['aria-label'] === 'Book catalogue results').props['aria-busy'], false);
        let focused = 0;
        nodes(tree).find(node => node.props['aria-label'] === 'Book catalogue results').props.ref.current = { focus: () => focused++ };
        const retry = find(tree, 'button', 'Try again');
        retry.props.ref.current = {};
        h.document.activeElement = retry.props.ref.current;
        fail = false; retry.props.onClick(); tree = await h.flush();
        assert.match(text(tree), /Page 2 of 63/);
        assert.equal(focused, 1);
    } finally { h.dispose(); }
});

test('pagination completion moves focus from navigation but leaves an edited search alone', async () => {
    const pending = [];
    const h = harness({ transport: url => {
        const page = Number(new URL(url, 'https://test.invalid').searchParams.get('page')) || 1;
        return page === 1 ? Promise.resolve(response(pagePayload())) : new Promise(resolve => pending.push({ page, resolve }));
    } });
    try {
        let tree = await h.flush(), focused = 0;
        const nav = nodes(tree).find(node => node.type === 'nav');
        const action = {};
        nav.props.ref.current = { contains: target => target === action };
        nodes(tree).find(node => node.props['aria-label'] === 'Book catalogue results').props.ref.current = { focus: () => focused++ };
        h.document.activeElement = action;
        find(tree, 'button', 'Next page').props.onClick(); await h.flush();
        pending[0].resolve(response(pagePayload(2))); tree = await h.flush();
        assert.equal(focused, 1);
        find(tree, 'button', 'Next page').props.onClick(); await h.flush();
        h.document.activeElement = {};
        pending[1].resolve(response(pagePayload(3))); await h.flush();
        assert.equal(focused, 1, 'a different focused control must not lose focus');
    } finally { h.dispose(); }
});

for (const action of ['submit', 'move focus', 'scroll', 'typeahead']) test(`catalogue search reveals completed results only for an unchanged explicit request: ${action}`, async () => {
    const pending = [];
    const h = harness({ transport: (url, options) => new URL(url, 'https://test.invalid').searchParams.get('q')
        ? new Promise(resolve => pending.push({ resolve, options })) : Promise.resolve(response(pagePayload())) });
    try {
        let tree = await h.flush();
        const focus = [], scroll = [], target = {}, viewport = { scrollTop: 0 };
        h.document.activeElement = target;
        nodes(tree).find(node => node.props['data-page-scroll-root']).props.ref.current = viewport;
        nodes(tree).find(node => node.props['aria-label'] === 'Book catalogue results').props.ref.current = {
            focus: options => focus.push(options), scrollIntoView: options => scroll.push(options),
        };
        nodes(tree).find(node => node.props.id === 'books-search').props.onChange({ target: { value: 'Apology' } });
        tree = await h.flush();
        if (action !== 'typeahead') {
            find(tree, 'form').props.onSubmit({ preventDefault() {} });
            tree = await h.flush();
            assert.equal(pending[0].options.signal.aborted, true);
        }
        assert.equal(focus.length, 0, 'pending results must not take focus');
        if (action === 'move focus') h.document.activeElement = {};
        if (action === 'scroll') viewport.scrollTop = 300;
        pending.at(-1).resolve(response(pagePayload(1, 1)));
        tree = await h.flush();
        assert.equal(cards(tree).length, 1);
        assert.equal(focus.length, action === 'submit' ? 1 : 0);
        assert.equal(scroll.length, action === 'submit' ? 1 : 0);
        if (action === 'submit') {
            assert.equal(focus[0].preventScroll, true);
            assert.equal(scroll[0].block, 'start');
        }
    } finally { h.dispose(); }
});

test('changing query during pagination hides previous results and ignores the late page', async () => {
    const pending = [];
    const h = harness({ transport: (url, options) => {
        const params = new URL(url, 'https://test.invalid').searchParams;
        return params.get('page') === '1' && !params.get('q') ? Promise.resolve(response(pagePayload()))
            : new Promise(resolve => pending.push({ resolve, options }));
    } });
    try {
        let tree = await h.flush();
        find(tree, 'button', 'Next page').props.onClick(); tree = await h.flush();
        nodes(tree).find(node => node.props.id === 'books-search').props.onChange({ target: { value: 'Changed query' } });
        tree = await h.flush();
        assert.equal(cards(tree).length, 0);
        assert.equal(find(tree, 'button', 'Next page'), undefined);
        assert.equal(pending[0].options.signal.aborted, true);
        pending[0].resolve(response(pagePayload(2))); tree = await h.flush();
        assert.equal(cards(tree).length, 0);
        pending[1].resolve(response(pagePayload())); tree = await h.flush();
        assert.equal(cards(tree).length, 24);
        assert.match(text(tree), /Page 1 of 63/);
    } finally { h.dispose(); }
});

test('reviewed larger PDF Download passes only its declared size to the existing bounded download', async () => {
    const data = pagePayload();
    data.books[0] = { ...data.books[0], bytes: 93140974,
        pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19850808' } };
    const h = harness({ transport: async () => response(data) });
    try {
        h.render(); const tree = await h.flush();
        const download = nodes(cards(tree)[0]).find(node => node.type === 'button' && node.props['aria-label']?.startsWith('Download PDF:'));
        await download.props.onClick({ preventDefault() {} }); await h.flush();
        assert.equal(h.downloads.length, 1); assert.equal(h.downloads[0].options.maximum, data.books[0].bytes);
        assert.deepEqual(h.clicks, [data.books[0].id + '.pdf']);
    } finally { h.dispose(); }
});

test('exact edition detail preserves source actions and never auto-opens a restricted PDF', async () => {
    const { openAccessBook } = await import('../../gateway/integrations/books-catalogue.mjs');
    const book = openAccessBook('doab-20.500.12854-82229');
    assert.equal(book.readingRestriction, 'rights_conflict');
    const path = '/books/api/pdf/' + book.id;
    const transport = async () => response({ ...book, accessType: 'open_access_pdf', readUrl: path, downloadUrl: path + '?download=1' });
    const h = harness({ editionId: book.id, editionMode: 'read', transport });
    try {
        const tree = await h.flush();
        assert.equal(find(tree, 'PdfReader'), undefined);
        assert.equal(find(tree, 'button', 'Download PDF'), undefined);
        assert.equal(find(tree, 'a', 'Official source').props.href, book.sourceUrl);
        assert.equal(find(tree, 'ReadingTorrents').props.query, book.title);
        assert.deepEqual(h.calls.map(call => call.url), ['/books/api/edition/' + book.id]);
    } finally { h.dispose(); }
});
