const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const sourceRoot = path.resolve(__dirname, '../src');
const poster = 'https://metadata.example/poster.jpg';
const background = 'https://metadata.example/background.jpg';
const title = (overrides = {}) => ({
    id: 'tt123', type: 'series', name: 'Community title', poster, background, ...overrides,
});
const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object'
    ? [tree, ...nodes(tree.props?.children)] : [];
const text = (tree) => Array.isArray(tree) ? tree.map(text).join(' ') : tree && typeof tree === 'object'
    ? text(tree.props?.children) : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';

// Run the real shelf and Image components with retained hook state and error
// callbacks. DOM style retention models React reusing the same keyed img;
// no network, provider metadata request or browser layout is exercised here.
function fixture(initialItems) {
    let stateSlots = [], cursor = 0;
    const slots = [];
    const React = {
        createElement: (type, props, ...children) => ({ type, key: props?.key ?? null, props: { ...props, children } }),
        useState(initial) {
            const index = cursor++, current = stateSlots;
            current[index] ??= { value: typeof initial === 'function' ? initial() : initial };
            return [current[index].value, (next) => {
                current[index].value = typeof next === 'function' ? next(current[index].value) : next;
            }];
        },
        useRef: (current) => ({ current }),
        useEffect() {},
        useCallback: (callback) => callback,
    };
    const modules = new Map();
    const window = { localStorage: { getItem: () => 'fixture-account' } };
    function load(relative) {
        if (modules.has(relative)) return modules.get(relative);
        const filename = path.join(sourceRoot, relative);
        const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: relative.endsWith('.js') ? relative + 'x' : relative,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
        });
        const module = { exports: {} };
        vm.runInNewContext(result.outputText, { module, exports: module.exports, window, require(name) {
            if (name.endsWith('/artworkFallback')) return require('../src/common/artworkFallback');
            if (name === 'react') return React;
            if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language: 'en' } }) };
            if (name === './discoveryCopy') return require('../src/routes/Board/discoveryCopy');
            if (name === 'stremio-router') return { useNavigateWithOrigin: () => ({ navigateWithOrigin() {} }) };
            if (name === 'stremio/core/accountStorage') return { getActiveAccountId: () => 'fixture-account' };
            if (name === './communityClient') return { loadCommunity() { assert.fail('No metadata requests in artwork tests'); } };
            if (name === './discoveryPolicy') return require('../src/routes/Board/discoveryPolicy');
            if (name === 'stremio/components/Image') return { __esModule: true, default: load('components/Image/Image.tsx').default };
            if (name.endsWith('.less')) return new Proxy({}, { get: (_, key) => key });
            throw new Error('Unexpected import: ' + name);
        } }, { filename });
        modules.set(relative, module.exports);
        return module.exports;
    }
    const CommunityShelf = load('routes/Board/CommunityShelf.js');
    let tree;
    const render = (items = initialItems) => {
        slots[0] = { value: { owner: 'fixture-account', items, loading: false, failures: 0, total: items.length, error: false } };
        stateSlots = slots; cursor = 0; tree = CommunityShelf(); return tree;
    };
    render();
    const artwork = () => nodes(tree).find((node) => node.props.className === 'artwork')?.props.children.flat(Infinity).find(Boolean) ?? null;
    function imageHarness() {
        let imageSlots = [], chainKey, domKey, target = null, image = null;
        const commit = () => {
            const node = artwork();
            if (!node || (typeof node.type !== 'function' && node.type !== 'img')) { image = null; return image; }
            if (node.type === 'img') image = node;
            else {
                const content = node.type(node.props);
                if (content.key !== chainKey) { chainKey = content.key; imageSlots = []; }
                stateSlots = imageSlots; cursor = 0; image = content.type(content.props);
            }
            if (!image) { target = null; domKey = undefined; return image; }
            const nextKey = image.key ?? 'unkeyed-img';
            if (!target || nextKey !== domKey) { target = { style: {} }; domKey = nextKey; }
            return image;
        };
        commit();
        return {
            commit,
            get image() { return image; },
            get style() { return target?.style; },
            fail() {
                assert.equal(image?.type, 'img', 'An image must be present to fail');
                image.props.onError({ currentTarget: target });
                return commit();
            },
        };
    }
    return { render, artwork, imageHarness, get tree() { return tree; } };
}

test('Community artwork falls from a failed poster to the same title background', () => {
    const f = fixture([title()]);
    const h = f.imageHarness();
    assert.equal(h.image.props.src, poster);
    h.fail();
    assert.equal(h.image?.props.src, background);
    assert.notEqual(h.style?.visibility, 'hidden');
    assert.equal(h.image.props.alt, '');
    assert.equal(h.image.props.loading, 'lazy');
    assert.equal(h.image.props.decoding, 'async');
});

test('Community titles with no poster can still show their declared background', () => {
    for (const missing of [null, '', ' ']) {
        const f = fixture([title({ poster: missing })]);
        assert.equal(f.imageHarness().image?.props.src, background);
    }
});

test('exhausted Community art leaves the title link and retries only changed metadata', () => {
    const f = fixture([title()]);
    const h = f.imageHarness();
    h.fail(); h.fail();
    assert.equal(h.image?.type, 'div', 'Exhausted artwork shows an illustration without a broken img');
    assert.match(h.image.props.style.backgroundImage, /books-assets\/illustrations\//);
    assert.match(text(h.image), /Illustrated placeholder/);
    assert.match(text(f.tree), /Community title/);
    f.render([title()]); h.commit();
    assert.equal(h.image?.type, 'div', 'An identical response keeps the illustration and does not restart failed requests');
    const updated = 'https://metadata.example/corrected-poster.jpg';
    f.render([title({ poster: updated })]); h.commit();
    assert.equal(h.image?.props.src, updated);
    assert.notEqual(h.style?.visibility, 'hidden', 'A corrected same-title poster must be visible');
    const link = nodes(f.tree).find((node) => node.type === 'a' && node.props.href.includes('/detail/'));
    assert.equal(link.props.href, '#/detail/series/tt123');
});

test('Community category labels honor declared Anime without treating all animation as Anime', () => {
    for (const [metadata, expected] of [
        [{ type: 'series', genres: ['Anime', 'Drama'] }, 'Anime'],
        [{ type: 'movie', links: [{ category: 'Genres', name: 'Anime' }] }, 'Anime'],
        [{ type: 'series', genres: ['Animation'] }, 'Series'],
        [{ type: 'movie', genres: ['Animation'] }, 'Movie'],
    ]) {
        const f = fixture([title(metadata)]);
        const link = nodes(f.tree).find((node) => node.type === 'a' && node.props.href.includes('/detail/'));
        assert.equal(link.props['aria-label'], 'Community title, ' + expected);
        assert.match(text(link), new RegExp('\\b' + expected + '\\b'));
    }
});
