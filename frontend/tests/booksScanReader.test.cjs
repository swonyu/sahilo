require('./fixtures/remoteSources.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { ACO_NAME, ACO_ABOUT, ACO_PROGRESS_KEY, createAcoProgress, parseAcoManifest } = require('../src/routes/Books/booksAco');
const { validBrowseBook, validBrowsePayload, MAX_BROWSE_BYTES } = require('../src/routes/Books/booksBrowse');
const { bookCover } = require('../src/routes/Books/booksCovers');

const identifier = 'nyu_aco000001';
const id = 'aco-' + identifier;
const edition = 'e'.repeat(64);
const owner = 'a'.repeat(64);
const otherOwner = 'b'.repeat(64);
const viewer = 'https://sites.dlib.nyu.edu/viewer';
const image = (index, size = 1600) => `${viewer}/api/image/books/${identifier}/${index}/full/!${size},${size}/0/default.jpg`;
const book = {
    id, providerId: 'aco', provider: ACO_NAME, title: 'الكتاب', authors: 'المؤلف', description: '',
    accessType: 'public_scan', availability: 'source_listed_scan', format: 'Scan', languageCode: 'ar', language: 'Arabic',
    readUrl: `/books/api/aco/${id}/manifest`, downloadUrl: null, coverUrl: image(1, 400), sourceUrl: `${viewer}/books/${identifier}/1`,
    license: { label: 'Public domain assessment by source', url: ACO_ABOUT }, rightsNote: 'Source assessed rights in publication countries.',
    publisher: 'المطبعة', year: 1910, alternateTitles: ['al-Kitāb'], partner: 'NYU',
};
const manifest = {
    id, editionVersion: edition, title: book.title, authors: [book.authors], language: 'Arabic', direction: 'rtl',
    pageCount: 3, sourceUrl: book.sourceUrl, rightsNote: book.rightsNote, downloadUrl: null,
    pages: [7, 2, 9].map((page) => ({ url: image(page), width: 2404, height: 3330, label: String(page) })),
};

test('ACO browse records require exact same-edition URLs and count their source independently', () => {
    assert.equal(validBrowseBook(book), true);
    assert.deepEqual(bookCover(book), { src: book.coverUrl, credit: ACO_NAME });
    for (const bad of [
        { id: id + '\n' }, { readUrl: '//outside.invalid' }, { coverUrl: image(1, 400) + '#other' },
        { sourceUrl: book.sourceUrl + '/2' }, { downloadUrl: '/fake.pdf' }, { availability: 'verified_pdf' },
        { languageCode: 'en' }, { alternateTitles: ['x'.repeat(1001)] },
    ]) assert.equal(validBrowseBook({ ...book, ...bad }), false, JSON.stringify(bad));
    assert.equal(bookCover({ ...book, coverUrl: book.coverUrl.replace('sites.dlib.nyu.edu', 'outside.invalid') }), null);

    const payload = { books: [book], total: 1, page: 1, pageSize: 24, pages: 1, catalogTotal: 5, sourceCounts: { obp: 4, doab: 0, aco: 1 },
        snapshot: { source: 'DOAB', fetchedAt: '2026-11-13T00:00:00Z', metadataLicense: { label: 'CC0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' } } };
    assert.equal(validBrowsePayload(payload), true);
    assert.equal(validBrowsePayload({ ...payload, sourceCounts: { ...payload.sourceCounts, aco: 0 } }), false);
});

test('scan manifest keeps provider canvas order and rejects off-provider, wrong-edition and oversized page data', () => {
    const parsed = parseAcoManifest(manifest, book);
    assert.deepEqual(parsed.pages.map((page) => page.url), [image(7), image(2), image(9)]);
    const badPage = (update) => [{ ...manifest.pages[0], ...update }, ...manifest.pages.slice(1)];
    for (const bad of [
        { id: 'aco-nyu_aco000099' }, { editionVersion: [edition] }, { pageCount: 4001 }, { direction: 'auto' },
        { pages: badPage({ url: image(7).replace('nyu.edu', 'nyu.edu.bad.test') }) },
        { pages: badPage({ url: image(7).replace(identifier, 'nyu_aco000099') }) },
        { pages: badPage({ url: image(7) + '?token=wrong' }) }, { pages: badPage({ url: image(0) }) },
        { pages: badPage({ url: image(2) }) }, { pages: badPage({ width: 0 }) }, { pages: badPage({ height: 50001 }) },
    ]) assert.equal(parseAcoManifest({ ...manifest, ...bad }, book), null, JSON.stringify(bad));
});

test('scan manifests preserve literal unknown geometry and still reject mixed or invalid dimensions', () => {
    const unknown = { ...manifest, pages: manifest.pages.map((page) => ({ ...page, width: 0, height: 0 })) };
    const parsed = parseAcoManifest(unknown, book);
    assert.deepEqual(parsed.pages, unknown.pages);
    assert.equal(parsed.editionVersion, manifest.editionVersion);
    for (const [width, height] of [[0, 1], [1, 0], [-1, 0], [0, -1], [0.5, 0], [0, 0.5], [50001, 1], [1, 50001], [null, 0]]) {
        assert.equal(parseAcoManifest({ ...unknown, pages: [{ ...unknown.pages[0], width, height }, ...unknown.pages.slice(1)] }, book), null);
    }
});

const filename = require.resolve('../src/routes/Books/ScanReader');
const source = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
}).code;
const nodes = (tree) => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];
const find = (tree, type, label) => nodes(tree).find((node) => node.type === type && (!label || node.children.includes(label)));
const response = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });

function harness(transport, saved) {
    const storage = new Map([['streamio-account', owner]]);
    let writes = 0, cachedOwner = owner, nextTimerId = null;
    const localStorage = { getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => { writes++; storage.set(key, value); } };
    const progress = createAcoProgress({ storage: localStorage, owner, currentOwner: () => localStorage.getItem('streamio-account') });
    if (saved) progress.save(id, edition, saved.index, saved.scrollTop, saved.zoom);
    const listeners = new Map(), documentListeners = new Map(), calls = [], timers = new Map();
    const document = { visibilityState: 'visible',
        addEventListener: (name, fn) => documentListeners.set(name, fn),
        removeEventListener: (name) => documentListeners.delete(name) };
    let slots = [], pending = [], cursor = 0, expired = 0, closed = 0, serial = 0;
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState(initial) {
            const i = cursor++;
            if (!(i in slots)) slots[i] = { value: initial };
            return [slots[i].value, (next) => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }];
        },
        useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
        useEffect(fn, deps) {
            const i = cursor++;
            const old = slots[i];
            if (!old || deps.some((value, j) => value !== old.deps[j])) {
                pending.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
            }
        },
    };
    react.useLayoutEffect = react.useEffect;
    const clock = {
        setTimeout(fn, ms) { const key = nextTimerId ?? ++serial; nextTimerId = null; timers.set(key, { fn, ms }); return key; },
        clearTimeout(key) { timers.delete(key); },
    };
    const mod = { exports: {} }, onSessionExpired = () => expired++;
    vm.runInNewContext(source, {
        module: mod, exports: mod.exports, localStorage, document, ...clock,
        window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
        require(name) {
            if (name === 'react') return react;
        if (name === './ReadingCompanion') return 'ReadingCompanion'; // Child behavior has its own focused tests.
            if (name === 'prop-types') return require('prop-types');
            if (name === './Books.less') return new Proxy({}, { get: (_, key) => key });
            if (name === '../../common/workspaceAccessRequest') return { peekWorkspaceAccess: () => cachedOwner === undefined || cachedOwner === null ? cachedOwner : { accountId: cachedOwner } };
            if (name === './booksSearch') return {
                startBooksSearchRequest: (url, options) => require('../src/routes/Books/booksSearch').startBooksSearchRequest(url, {
                    ...options, timers: clock, fetchImpl: (url, opts) => { calls.push({ url, opts }); return transport(url, opts); },
                }),
            };
            return require('../src/routes/Books/' + name.slice(2));
        },
    }, { filename });
    const render = () => {
        cursor = 0; pending = [];
        const tree = mod.exports({ book, identity: owner, onClose: () => closed++, onSessionExpired });
        pending.forEach((fn) => fn());
        return tree;
    };
    return {
        render, calls, storage, localStorage, progress, timers,
        get expired() { return expired; },
        get closed() { return closed; },
        get writes() { return writes; },
        forceNextTimerZero() { nextTimerId = 0; },
        cachedOwner(value) { cachedOwner = value; },
        lifecycle(kind) {
            if (kind === 'pagehide') listeners.get('pagehide')?.({ type: 'pagehide', persisted: false });
            else { document.visibilityState = kind; documentListeners.get('visibilitychange')?.({ type: 'visibilitychange' }); }
        },
        capturePagehide() { return listeners.get('pagehide'); },
        listenerCounts() { return { window: listeners.size, document: documentListeners.size }; },
        async flush() {
            for (let i = 0; i < 2; i++) await new Promise((resolve) => setImmediate(resolve));
            return render();
        },
        advance(ms) {
            for (const [key, timer] of Array.from(timers)) if (timer.ms === ms) { timers.delete(key); timer.fn(); }
        },
        switchAccount() {
            storage.set('streamio-account', otherOwner);
            cachedOwner = otherOwner;
            listeners.get('storage')?.({ key: 'streamio-account' });
        },
        dispose() { slots.forEach((slot) => slot.cleanup?.()); slots = []; },
    };
}

function mountImage(tree, scrollTop = 0) {
    const node = find(tree, 'img');
    const viewport = nodes(tree).find((node) => node.props.className === 'scan-page');
    const element = { naturalWidth: 1000, naturalHeight: 1400 };
    const scroller = { scrollTop };
    node.props.ref.current = element;
    viewport.props.ref.current = scroller;
    return { node, viewport, element, scroller, load: () => node.props.onLoad({ currentTarget: element }),
        fail: () => node.props.onError({ currentTarget: element }) };
}

test('unknown-size scans use intrinsic image geometry and retain successful-load progress and account cancellation', async () => {
    const unknown = { ...manifest, pages: manifest.pages.map((page) => ({ ...page, width: 0, height: 0 })) };
    const h = harness(async () => response(unknown), { index: 1, scrollTop: 425, zoom: 150 });
    try {
        h.render(); const first = mountImage(await h.flush());
        assert.equal(first.node.props.width, undefined); assert.equal(first.node.props.height, undefined);
        assert.equal(first.node.props.style.width, '150%');
        first.element.naturalWidth = 0; first.element.naturalHeight = 0;
        first.load();
        assert.ok(find(h.render(), 'button', 'Retry page'));
        assert.equal(h.progress.load(id, edition).scrollTop, 425);
        find(h.render(), 'button', 'Retry page').props.onClick();
        const retry = mountImage(h.render()); retry.load();
        assert.equal(retry.scroller.scrollTop, 425);
        assert.equal(h.progress.load(id, edition).index, 1);
        const saved = h.storage.get(ACO_PROGRESS_KEY);
        h.switchAccount(); retry.load();
        assert.equal(h.storage.get(ACO_PROGRESS_KEY), saved);
        assert.equal(find(h.render(), 'img'), undefined);
    } finally { h.dispose(); }
});

test('reader restores its account and edition after image load, keeps a failed page out of progress, and retries', async () => {
    const h = harness(async () => response(manifest), { index: 1, scrollTop: 425, zoom: 150 });
    try {
        h.render();
        let tree = await h.flush();
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0].url, book.readUrl);
        assert.equal(h.calls[0].opts.credentials, 'same-origin');
        assert.equal(nodes(tree).filter((node) => node.type === 'img').length, 1);
        const first = mountImage(tree);
        assert.equal(first.node.props.src, image(2));
        assert.equal(first.node.props.referrerPolicy, 'no-referrer');
        assert.equal(first.node.props.style.width, '150%');
        assert.equal(first.viewport.props.dir, 'rtl');
        assert.equal(first.scroller.scrollTop, 0);
        first.load();
        assert.equal(first.scroller.scrollTop, 425);
        first.scroller.scrollTop = 510;
        first.viewport.props.onScroll();
        h.advance(250);
        assert.equal(h.progress.load(id, edition).scrollTop, 510);

        tree = h.render();
        find(tree, 'button', 'Next page').props.onClick();
        const next = mountImage(h.render());
        assert.equal(next.node.props.src, image(9));
        first.load();
        assert.equal(h.progress.load(id, edition).index, 1);
        next.fail();
        tree = h.render();
        assert.equal(find(tree, 'img'), undefined);
        assert.equal(h.progress.load(id, edition).scrollTop, 510);
        find(tree, 'button', 'Retry page').props.onClick();
        const retry = mountImage(h.render());
        next.load();
        assert.equal(h.progress.load(id, edition).index, 1);
        retry.load();
        assert.equal(h.progress.load(id, edition).index, 2);
        assert.equal(h.progress.load(id, edition).scrollTop, 0);
        assert.equal(h.progress.load(id, 'f'.repeat(64)), null);
        find(h.render(), 'button', 'Back to Books').props.onClick();
        assert.equal(h.closed, 1);
    } finally { h.dispose(); }
});

test('expiry cancels a pending manifest and old image callbacks cannot write across accounts', async () => {
    let release;
    const pending = harness(() => new Promise((resolve) => { release = resolve; }));
    try {
        pending.render();
        await pending.flush();
        pending.switchAccount();
        assert.equal(pending.calls[0].opts.signal.aborted, true);
        release(response({}, 401));
        assert.equal(find(await pending.flush(), 'img'), undefined);
        assert.equal(pending.expired, 1);
    } finally { pending.dispose(); }

    const opened = harness(async () => response(manifest));
    try {
        opened.render();
        const first = mountImage(await opened.flush());
        opened.switchAccount();
        first.load();
        assert.equal(opened.storage.has(ACO_PROGRESS_KEY), false);
        assert.equal(find(opened.render(), 'img'), undefined);
        assert.equal(opened.expired, 1);
    } finally { opened.dispose(); }
});

test('a bounded manifest rejects oversized responses, retries, and times out without recording progress', async () => {
    let attempt = 0;
    const h = harness(async () => ++attempt === 1 ? response(manifest, 200, { 'Content-Length': String(MAX_BROWSE_BYTES + 1) }) : response(manifest));
    try {
        h.render();
        let tree = await h.flush();
        assert.equal(find(tree, 'img'), undefined);
        find(tree, 'button', 'Retry scan').props.onClick();
        h.render(); tree = await h.flush();
        const image = mountImage(tree);
        h.advance(12000);
        assert.ok(find(h.render(), 'button', 'Retry page'));
        image.load();
        assert.equal(h.storage.has(ACO_PROGRESS_KEY), false);
    } finally { h.dispose(); }

    let release;
    const slow = harness(() => new Promise((resolve) => { release = resolve; }));
    try {
        slow.render(); await slow.flush();
        slow.advance(12000);
        assert.ok(find(slow.render(), 'button', 'Retry scan'));
        assert.equal(slow.calls[0].opts.signal.aborted, true);
        release(response(manifest));
        assert.equal(find(await slow.flush(), 'img'), undefined);
    } finally { slow.dispose(); }

    const expired = harness(async () => response({}, 401));
    try {
        expired.render();
        assert.equal(find(await expired.flush(), 'img'), undefined);
        assert.equal(expired.expired, 1);
    } finally { expired.dispose(); }
});

test('the browser parser accepts the gateway adapter output for an actual IIIF-shaped fixture', async () => {
    const { createAcoReader } = await import('../../gateway/integrations/books-aco-reader.mjs');
    const { Readable } = require('node:stream');
    const fixture = require('../../gateway/fixtures/books-aco/synthetic-manifest.json').manifest;
    const exactBook = {
        ...book,
        id: 'aco-fixture_aco000001',
        readUrl: '/books/api/aco/aco-fixture_aco000001/manifest',
        coverUrl: `${viewer}/api/image/books/fixture_aco000001/1/full/!400,400/0/default.jpg`,
        sourceUrl: `${viewer}/books/fixture_aco000001/1`,
    };
    const gatewayReader = createAcoReader({
        getBook: () => exactBook,
        transport: async () => Object.assign(Readable.from([Buffer.from(JSON.stringify(fixture))]), {
            statusCode: 200, headers: { 'content-type': 'application/ld+json' },
        }),
    });
    const dto = await gatewayReader.getManifest(exactBook.id, { accountId: owner });
    const parsed = parseAcoManifest(dto, exactBook);
    assert.equal(parsed?.pageCount, 2);
    assert.equal(parsed?.direction, 'rtl');
    assert.deepEqual(parsed?.pages, dto.pages);
});


async function openedPendingScan({ timerZero = false } = {}) {
    const h = harness(async () => response(manifest), { index: 1, scrollTop: 425, zoom: 150 });
    h.render();
    const image = mountImage(await h.flush());
    image.load(); h.render();
    assert.equal(h.progress.load(id, edition).scrollTop, 425);
    if (timerZero) h.forceNextTimerZero();
    image.scroller.scrollTop = 510;
    image.viewport.props.onScroll();
    assert.equal(h.progress.load(id, edition).scrollTop, 425);
    if (timerZero) assert.equal(h.timers.has(0), true);
    return { h, image };
}

async function assertScanReopensAt(saved, expected) {
    const reopened = harness(async () => response(manifest), saved);
    try {
        reopened.render();
        const image = mountImage(await reopened.flush());
        image.load();
        assert.equal(image.scroller.scrollTop, expected);
    } finally { reopened.dispose(); }
}

for (const kind of ['pagehide', 'hidden']) for (const timerZero of [false, true]) {
    test('pending owned scan checkpoint survives ' + kind + ' with ' + (timerZero ? 'zero' : 'nonzero') + ' timer id', async () => {
        const { h } = await openedPendingScan({ timerZero });
        try {
            h.lifecycle(kind);
            const saved = h.progress.load(id, edition);
            await assertScanReopensAt(saved, 510);
            assert.equal(saved.scrollTop, 510);
            assert.equal(saved.zoom, 150);
            assert.equal([...h.timers.values()].some((timer) => timer.ms === 250), false);
            const writes = h.writes;
            h.lifecycle('hidden'); h.lifecycle('pagehide'); h.advance(250);
            assert.equal(h.writes, writes, 'departure flush and cancelled debounce are idempotent');
        } finally { h.dispose(); }
    });
}

for (const kind of ['unmount', 'back', 'blur', 'debounce']) {
    test('pending scan checkpoint retains ' + kind + ' behavior', async () => {
        const { h, image } = await openedPendingScan();
        try {
            if (kind === 'unmount') h.dispose();
            else if (kind === 'back') find(h.render(), 'button', 'Back to Books').props.onClick();
            else if (kind === 'blur') image.viewport.props.onBlur();
            else h.advance(250);
            const saved = h.progress.load(id, edition);
            assert.equal(saved.scrollTop, 510);
            await assertScanReopensAt(saved, 510);
        } finally { h.dispose(); }
    });
}

test('visible events do not flush and hidden without a pending sample does not rewrite progress', async () => {
    const { h } = await openedPendingScan();
    try {
        h.lifecycle('visible'); assert.equal(h.progress.load(id, edition).scrollTop, 425);
        h.advance(250);
        const writes = h.writes;
        h.lifecycle('hidden'); h.lifecycle('pagehide');
        assert.equal(h.writes, writes);
    } finally { h.dispose(); }
});

for (const boundary of ['storage-event', 'marker-only', 'cached-owner-only', 'revoked-owner']) {
    test('departure discards the old scan sample at ' + boundary + ' ownership boundary', async () => {
        const { h } = await openedPendingScan();
        try {
            const before = h.storage.get(ACO_PROGRESS_KEY);
            if (boundary === 'storage-event') h.switchAccount();
            else if (boundary === 'marker-only') h.storage.set('streamio-account', otherOwner);
            else h.cachedOwner(boundary === 'cached-owner-only' ? otherOwner : null);
            h.lifecycle('pagehide'); h.lifecycle('hidden');
            assert.equal(h.storage.get(ACO_PROGRESS_KEY), before);
            h.storage.set('streamio-account', owner); h.cachedOwner(owner); h.advance(250);
            assert.equal(h.storage.get(ACO_PROGRESS_KEY), before, 'discarded old work cannot return after ownership changes back');
        } finally { h.dispose(); }
    });
}

test('a queued old timer and a new failed view cannot overwrite the last ready scan', async () => {
    const { h } = await openedPendingScan();
    try {
        const oldTimer = [...h.timers.values()].find((timer) => timer.ms === 250).fn;
        find(h.render(), 'button', 'Next page').props.onClick();
        const next = mountImage(h.render()); next.fail();
        const before = h.storage.get(ACO_PROGRESS_KEY);
        oldTimer(); h.lifecycle('pagehide'); h.lifecycle('hidden');
        assert.equal(h.storage.get(ACO_PROGRESS_KEY), before);
        assert.equal(h.progress.load(id, edition).index, 1);
        assert.equal(h.progress.load(id, edition).scrollTop, 510);
    } finally { h.dispose(); }
});

test('departure cleanup removes listeners and stale closed callbacks cannot write', async () => {
    const { h } = await openedPendingScan();
    const late = h.capturePagehide();
    h.dispose();
    const before = h.storage.get(ACO_PROGRESS_KEY);
    assert.deepEqual(h.listenerCounts(), { window: 0, document: 0 });
    late?.(); h.lifecycle('pagehide'); h.lifecycle('hidden'); h.advance(250);
    assert.equal(h.storage.get(ACO_PROGRESS_KEY), before);
});

test('failed or unread scan images never become departure progress', async () => {
    const h = harness(async () => response(manifest));
    try {
        h.render(); const image = mountImage(await h.flush());
        image.fail(); image.scroller.scrollTop = 510; image.viewport.props.onScroll();
        h.lifecycle('hidden'); h.lifecycle('pagehide');
        assert.equal(h.storage.has(ACO_PROGRESS_KEY), false);
    } finally { h.dispose(); }
});
