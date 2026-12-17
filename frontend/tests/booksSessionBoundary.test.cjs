const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const filename = require.resolve('../src/routes/Books/Books.js');
const source = babel.transformSync(fs.readFileSync(filename, 'utf8').replace('React.lazy(() => import(\'./PdfReader\'))', 'React.lazy(() => null)'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
}).code;
function harness() {
    let identity = { accountId: 'A' }, state = [], cursor = 0;
    const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), lazy: (fn) => fn,
        useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial; return [state[i], (value) => { state[i] = typeof value === 'function' ? value(state[i]) : value; }]; },
        useCallback: (fn) => { cursor++; return fn; }, useEffect() { cursor++; } };
    const mod = { exports: {} };
    vm.runInNewContext(source, { module: mod, exports: mod.exports, React: react, URLSearchParams, require(name) {
        if (name === 'react') return react;
        if (name === 'prop-types') return require('prop-types');
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language: 'ar' } }) };
        if (name === 'stremio/components') return { MainNavBars: 'MainNavBars' };
        if (name === '../../common/useWorkspaceAccess') return { default: () => identity };
        if (name === '../../common/workspaceAccessRequest') return { clearWorkspaceAccess() { return undefined; }, getWorkspaceAccess: async () => identity };
        if (name === '../StoryCompanion/adaptations.json') return require('../src/routes/StoryCompanion/adaptations.json');
        if (name === '../ReadingTorrents/ReadingTorrents') return 'ReadingTorrents';
        if (name === './readingToolsModel') return require('../src/routes/Books/readingToolsModel');
        if (name === './booksClassics') return require('../src/routes/Books/booksClassics');
        if (name === './ClassicShelves') return 'ClassicShelves';
        if (name === './ClassicDownload') return 'ClassicDownload';
        if (name === './ArabicBooksShelf') return 'ArabicBooksShelf';
        if (name === './booksAcoCopy') return require('../src/routes/Books/booksAcoCopy');
        if (name === './booksAco') return require('../src/routes/Books/booksAco');
        if (name === './booksClassicsCopy') return require('../src/routes/Books/booksClassicsCopy');
        if (name === './BookCover') return 'BookCover';
        if (name === './PublisherPreview') return 'PublisherPreview';
        if (name === './DevicePdf') return { PrepareDevicePdf: 'PrepareDevicePdf', DevicePdf: 'DevicePdf' };
        if (name === './booksCovers') return require('../src/routes/Books/booksCovers');
        if (name === './booksCopy') return require('../src/routes/Books/booksCopy');
        if (name === './booksPolicy') return require('../src/routes/Books/booksPolicy');
        if (name === './booksDownload') return require('../src/routes/Books/booksDownload');
        if (name === './booksAsync') return require('../src/routes/Books/booksAsync');
        if (name === './booksRecent') return require('../src/routes/Books/booksRecent');
        if (name === '../../translations/readingDiscovery.en.json') return require('../src/translations/readingDiscovery.en.json');
        if (name === './booksBrowse') return require('../src/routes/Books/booksBrowse');
        if (name === './booksSearch') return require('../src/routes/Books/booksSearch');
        if (name === './Books.less') return {};
        throw Error(name);
    }, window: { dispatchEvent() { return true; } }, Event: function Event(name) { this.type = name; } }, { filename });
    return { render: () => { cursor = 0; return mod.exports(); }, switchTo(value) { identity = value; } };
}
const child = (tree) => tree;

function publisherPreviewHarness(identity = 'a'.repeat(64)) {
    const componentFile = require.resolve('../src/routes/Books/PublisherPreview.js');
    const componentSource = babel.transformSync(fs.readFileSync(componentFile, 'utf8'), {
        configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename: componentFile,
    }).code;
    let slots = [], cursor = 0, pending = [], identityValue = identity;
    const listeners = new Map();
    const timeouts = new Map();
    const stored = new Map();
    let nextTimeout = 1;
    const window = {
        localStorage: {
            getItem(key) { return stored.get(key) ?? null; },
            setItem(key, value) { stored.set(key, value); },
        },
        addEventListener(type, listener) { listeners.set(type, listener); },
        removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); },
        setTimeout(callback) { const id = nextTimeout++; timeouts.set(id, callback); return id; },
        clearTimeout(id) { timeouts.delete(id); },
    };
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState(initial) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
            return [slots[index].value, (next) => { slots[index].value = typeof next === 'function' ? next(slots[index].value) : next; }];
        },
        useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
        useCallback(fn, deps) {
            const index = cursor++; const old = slots[index];
            if (!old || deps.some((dep, item) => dep !== old.deps[item])) slots[index] = { fn, deps };
            return slots[index].fn;
        },
        useEffect(fn, deps) {
            const index = cursor++; const old = slots[index];
            if (!old || deps.some((dep, item) => dep !== old.deps[item])) pending.push(() => { old?.cleanup?.(); slots[index] = { deps, cleanup: fn() }; });
        },
    };
    const mod = { exports: {} };
    vm.runInNewContext(componentSource, { module: mod, exports: mod.exports, React: react, window, require(name) {
        if (name === 'react') return react;
        if (name === 'prop-types') return require('prop-types');
        if (name === './Books.less') return new Proxy({}, { get: (_, key) => key });
        if (name === './publisherPreviewState') return require('../src/routes/Books/publisherPreviewState');
        if (name === './publisherPreviewCopy') return require('../src/routes/Books/publisherPreviewCopy');
        throw Error(name);
    } }, { filename: componentFile });
    const component = mod.exports;
    function render() {
        cursor = 0; pending = [];
        const tree = component({ identity: identityValue });
        const effects = pending; pending = []; effects.forEach((effect) => effect());
        return tree;
    }
    return {
        render, listeners, timeouts, stored, window,
        setIdentity(value) { identityValue = value; },
        unmount() { slots.forEach((slot) => slot?.cleanup?.()); slots = []; },
        fireMessage(message) { listeners.get('message')?.(message); },
    };
}

const allNodes = (tree) => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(allNodes)];
const findNode = (tree, predicate) => allNodes(tree).find(predicate);

test('actual Books component replaces entire File/Pdf owner on session expiry or account change', () => {
    const h = harness();
    const a = h.render(); const mountedA = child(a);
    assert.equal(mountedA.props.identity, 'A');
    h.switchTo({ accountId: 'B' }); const b = h.render(); const mountedB = child(b);
    assert.equal(mountedB.props.identity, 'B'); assert.notEqual(mountedA.props.key, mountedB.props.key);
    mountedB.props.onSessionExpired(); const expired = h.render();
    assert.equal(expired.type, 'MainNavBars');
    assert.equal(expired.children[0].children[0].props.role, 'alert');
    assert.match(expired.children[0].children[0].children[0], /جلسة|انتهت|التحقق/);
    const device = findNode(expired, node => node.type === 'DevicePdf');
    assert.deepEqual(Object.keys(device.props), []);
    assert.equal(findNode(expired, node => node.type === mountedB.type), undefined);
});

test('publisher preview rejects spoofed messages, saves validated progress, and cleans up on close and unmount', () => {
    const h = publisherPreviewHarness();
    let tree = h.render();
    const input = findNode(tree, (node) => node.props?.id === 'publisher-preview-isbn');
    input.props.onChange({ target: { value: '978-0-306-40615-7' } });
    tree = h.render();
    findNode(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    tree = h.render();
    const frame = findNode(tree, (node) => node.type === 'iframe');
    assert.equal(frame.props.sandbox, 'allow-scripts');
    assert.match(frame.props.src, /isbn=9780306406157&page=1$/);
    const childWindow = {};
    frame.props.ref.current = { contentWindow: childWindow };
    const loaded = { type: 'streamio-publisher-preview', isbn: '9780306406157', status: 'loaded', page: 37 };
    h.fireMessage({ source: {}, origin: 'null', data: loaded });
    h.fireMessage({ source: childWindow, origin: 'https://publisher.example', data: loaded });
    h.fireMessage({ source: childWindow, origin: 'null', data: { ...loaded, isbn: '9780306406158' } });
    h.fireMessage({ source: childWindow, origin: 'null', data: { ...loaded, page: 0 } });
    tree = h.render();
    assert.match(allNodes(tree).map((node) => node.children || []).flat(Infinity).join(' '), /Loading publisher preview/);
    assert.equal(h.stored.size, 0);

    h.fireMessage({ source: childWindow, origin: 'null', data: loaded });
    tree = h.render();
    assert.match(allNodes(tree).map((node) => node.children || []).flat(Infinity).join(' '), /page 37/);
    assert.equal(JSON.parse(h.stored.get(`streamio-publisher-preview:v1:${'a'.repeat(64)}`))[0].page, 37);

    findNode(tree, (node) => node.type === 'button' && node.children?.includes('Close preview')).props.onClick();
    tree = h.render();
    assert.equal(findNode(tree, (node) => node.type === 'iframe'), undefined);
    assert.equal(h.listeners.has('message'), false);
    h.unmount();
});

test('publisher preview state is isolated across the keyed account boundary and its listener is removed on unmount', () => {
    const accountA = publisherPreviewHarness();
    let tree = accountA.render();
    findNode(tree, (node) => node.props?.id === 'publisher-preview-isbn').props.onChange({ target: { value: '9780306406157' } });
    tree = accountA.render(); findNode(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    tree = accountA.render();
    const frame = findNode(tree, (node) => node.type === 'iframe');
    const childWindow = {};
    frame.props.ref.current = { contentWindow: childWindow };
    accountA.fireMessage({ source: childWindow, origin: 'null', data: { type: 'streamio-publisher-preview', isbn: '9780306406157', status: 'loaded', page: 37 } });
    accountA.render();
    accountA.unmount();
    assert.equal(accountA.listeners.has('message'), false);
    assert.equal(JSON.parse(accountA.stored.get(`streamio-publisher-preview:v1:${'a'.repeat(64)}`))[0].page, 37);

    const accountB = publisherPreviewHarness('b'.repeat(64));
    tree = accountB.render();
    findNode(tree, (node) => node.props?.id === 'publisher-preview-isbn').props.onChange({ target: { value: '9780306406157' } });
    tree = accountB.render(); findNode(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    tree = accountB.render();
    assert.match(findNode(tree, (node) => node.type === 'iframe').props.src, /page=1$/);
    accountB.unmount();
});
