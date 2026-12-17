const test = require('node:test');
const assert = require('node:assert/strict');
const { matchPath } = require('react-router');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');
const {
    CHANNEL,
    VERSION,
    canonicalizeReaderRoute,
    getInitialReaderRoute,
    parseChildMessage,
    createParentMessage,
} = require('../src/routes/Manga/frameBridge');

const origin = 'https://streamio.example';
const childWindow = {};
const event = (data, overrides = {}) => ({ origin, source: childWindow, data, ...overrides });
const message = (type, extra = {}) => ({ channel: CHANNEL, version: VERSION, type, ...extra });

test('a saved Manga route mounts only the current account shelf, even when the catalog cannot respond', () => {
    const id = '1'.repeat(40) + ':2';
    let account = 'a'.repeat(64), search = '?file=' + encodeURIComponent(id) + '&reader=%2Ftitle%2F123';
    const opened = [], navigations = [], effects = [], probes = [], timers = [];
    const win = Object.assign(new EventTarget(), {
        fetch: () => { throw Error('Unexpected request'); },
        setTimeout: (_, ms) => { timers.push(ms); return 1; }, clearTimeout() {},
    });
    const Manga = loadActualModule('routes/Manga/Manga.js', {
        react: { ...React, useEffect: (effect) => effects.push(effect) },
        'react-router': { useLocation: () => ({ search }), useNavigate: () => (...args) => navigations.push(args) },
        'stremio/components': { MainNavBars: ({ children }) => children },
        'stremio/common/useWorkspaceAccess': { default: () => account && { accountId: account } },
        '../../common/workspaceAccessRequest': { getWorkspaceAccess: async () => ({ accountId: account }) },
        '../ReadingTorrents/ReadingTorrents': (props) => { opened.push(props); return React.createElement('dialog', { open: true }); },
        './sessionBoundary': { probeMangaSession: (...args) => { probes.push(args); return new Promise(() => {}); } },
    }, { window: win, URLSearchParams, AbortController });
    const render = () => {
        const html = renderToStaticMarkup(React.createElement(Manga));
        const cleanups = effects.splice(0).map((effect) => effect());
        cleanups.forEach(cleanup => cleanup?.());
        return html;
    };
    for (const current of ['a'.repeat(64), 'b'.repeat(64)]) {
        account = current;
        assert.match(render(), /<dialog/);
        const props = opened.at(-1);
        assert.equal(props.identity, current);
        assert.equal(props.savedFile, id);
        assert.equal(props.kind, 'manga');
        assert.equal(props.initiallyOpen, true);
    }
    opened.at(-1).onClose();
    assert.equal(navigations[0][0].pathname, '/manga');
    assert.equal(navigations[0][0].search, '?reader=%2Ftitle%2F123');
    assert.equal(navigations[0][1].replace, true);
    account = null;
    assert.doesNotMatch(render(), /<dialog|<iframe/);
    assert.equal(opened.length, 2);
    assert.deepEqual(probes, []);
    assert.deepEqual(timers, []);
    account = 'a'.repeat(64);
    search = '?file=invalid';
    render();
    assert.equal(probes.length, 1);
    assert.equal(timers.length, 1);
    assert.equal(opened.length, 2);
});

test('reader routes are canonical local paths with a bounded length', () => {
    assert.equal(canonicalizeReaderRoute('/chapter/one?page=2'), '/chapter/one?page=2');
    assert.equal(canonicalizeReaderRoute('/chapter one'), '/chapter%20one');
    assert.equal(canonicalizeReaderRoute(`/${'ع'.repeat(680)}`).length, 4081);
    assert.equal(canonicalizeReaderRoute(`/${'ع'.repeat(683)}`), null);
    assert.equal(canonicalizeReaderRoute(''), null);
    assert.equal(canonicalizeReaderRoute('chapter/one'), null);
    assert.equal(canonicalizeReaderRoute('//outside.example/path'), null);
    assert.equal(canonicalizeReaderRoute('/chapter\\one'), null);
    assert.equal(canonicalizeReaderRoute('/chapter\nnext'), null);
    assert.equal(canonicalizeReaderRoute(`/${'x'.repeat(4096)}`), null);
});

test('initial Manga location reads only a valid reader query and otherwise starts at root', () => {
    assert.equal(getInitialReaderRoute(''), '/');
    assert.equal(getInitialReaderRoute('?reader=%2Fchapter%2Fone'), '/chapter/one');
    assert.equal(getInitialReaderRoute('?reader=%2F%2Foutside.example'), '/');
    assert.equal(getInitialReaderRoute('?reader=%2Fchapter%5Cprivate'), '/');
});

test('the /manga route also matches the slash-terminated URL', () => {
    assert.ok(matchPath({ path: '/manga', end: true }, '/manga'));
    assert.ok(matchPath({ path: '/manga', end: true }, '/manga/'));
});

test('child messages require the current same-origin iframe and a known envelope shape', () => {
    const navigateMessage = message('navigate', { route: '/chapter/2' });
    assert.deepEqual(parseChildMessage(event(navigateMessage), origin, childWindow), { type: 'navigate', route: '/chapter/2' });
    assert.deepEqual(parseChildMessage(event(message('replace', { route: '/chapter/resolved' })), origin, childWindow), { type: 'replace', route: '/chapter/resolved' });
    assert.equal(parseChildMessage(event(navigateMessage), origin, null), null);
    assert.equal(parseChildMessage(event(navigateMessage, { origin: 'https://elsewhere.example' }), origin, childWindow), null);
    assert.equal(parseChildMessage(event(navigateMessage, { source: {} }), origin, childWindow), null);
    assert.equal(parseChildMessage(event(message('navigate', { route: '//elsewhere.example' })), origin, childWindow), null);
    assert.equal(parseChildMessage(event(message('replace', { route: '//elsewhere.example' })), origin, childWindow), null);
    assert.equal(parseChildMessage(event(message('unknown')), origin, childWindow), null);
    assert.equal(parseChildMessage(event(message('home', { route: '/' })), origin, childWindow), null);
    assert.equal(parseChildMessage(event({ ...message('ready'), extra: true }), origin, childWindow), null);
});

test('archive export requires the current ready account and a same-origin blob with a safe filename', () => {
    const accountId = 'a'.repeat(64);
    const url = `blob:${origin}/8e35d724-9712-4b17-8b88-c93532572368`;
    const request = message('download', { accountId, url, filename: 'peppercarrot-e1.zip' });
    const read = (data, overrides = {}, expected = accountId) => parseChildMessage(event(data, overrides), origin, childWindow, expected);
    assert.deepEqual(read(request), { type: 'download', accountId, url, filename: 'peppercarrot-e1.zip' });
    assert.equal(read({ ...request, filename: 'peppercarrot-e1.cbz' }).filename, 'peppercarrot-e1.cbz');
    assert.equal(read({ ...request, filename: 'Pepper Carrot 1.zip' }).filename, 'Pepper Carrot 1.zip');
    const loopback = 'http://127.0.0.1:18856';
    const localUrl = url.replace(origin, loopback);
    assert.equal(parseChildMessage(event({ ...request, url: localUrl }, { origin: loopback }), loopback, childWindow, accountId).url, localUrl);
    assert.equal(read(request, {}, null), null);
    assert.equal(read(request, {}, 'b'.repeat(64)), null);
    assert.equal(read({ ...request, accountId: 'a' }), null);
    assert.equal(read(request, { source: {} }), null);
    assert.equal(read(request, { origin: 'https://outside.example' }), null);
    assert.equal(read({ ...request, route: '/' }), null);
    assert.equal(read(message('home', { url })), null);
    for (const rejected of [origin + '/archive.zip', 'javascript:alert(1)', url.replace(origin, 'https://outside.example'),
        url.replace(origin, `${origin}.outside.example`), `${url}?file=1`, `${url}#x`, `blob:${origin}/other`]) {
        assert.equal(read({ ...request, url: rejected }), null, rejected);
    }
    for (const filename of ['../book.zip', 'book\\archive.cbz', 'book.html', 'book.zip\n', `x${'y'.repeat(120)}.zip`]) {
        assert.equal(read({ ...request, filename }), null, filename);
    }
});

test('parent handshake messages bind connect to identity and validate restore routes', () => {
    assert.deepEqual(createParentMessage('connect', undefined, 'a'.repeat(64)), { channel: CHANNEL, version: VERSION, type: 'connect', accountId: 'a'.repeat(64) });
    assert.deepEqual(createParentMessage('restore', '/chapter/3'), { channel: CHANNEL, version: VERSION, type: 'restore', route: '/chapter/3' });
    assert.equal(createParentMessage('restore', '//elsewhere.example'), null);
    assert.equal(createParentMessage('ready'), null);
});

const { probeMangaSession } = require('../src/routes/Manga/sessionBoundary');
test('ready requires exact account identity and new protocol; legacy ready is rejected', () => {
    assert.equal(parseChildMessage(event(message('ready')), origin, childWindow), null);
    assert.deepEqual(parseChildMessage(event(message('ready', { accountId: 'a'.repeat(64) })), origin, childWindow), { type: 'ready', accountId: 'a'.repeat(64) });
    assert.equal(parseChildMessage(event(message('ready', { accountId: 'invalid' })), origin, childWindow), null);
    assert.equal(createParentMessage('connect'), null);
});
test('fresh session probe distinguishes expiry, switched identity, invalid data and network failure without framing login', async () => {
    const signal = new AbortController().signal;
    let options;
    const fetcher = (status, body) => async (url, opts) => { assert.equal(url, '/manga/api/session'); options = opts; return {status, ok: status === 200, json: async () => body}; };
    assert.deepEqual(await probeMangaSession(fetcher(401), signal), { status: 'auth-required' });
    assert.deepEqual(await probeMangaSession(fetcher(200, { accountId: 'b'.repeat(64) }), signal, 'a'.repeat(64)), { status: 'account-changed' });
    assert.deepEqual(await probeMangaSession(fetcher(200, { accountId: 'b'.repeat(64) }), signal), { status: 'valid', accountId: 'b'.repeat(64) });
    assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store'); assert.equal(options.redirect, 'error'); assert.equal(options.signal, signal);
    await assert.rejects(probeMangaSession(fetcher(200, {}), signal));
    await assert.rejects(probeMangaSession(fetcher(500), signal));
    await assert.rejects(probeMangaSession(async () => { throw new Error('offline'); }, signal));
});
