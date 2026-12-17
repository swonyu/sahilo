const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const ts = require('typescript');
const sourceRoot = path.resolve(__dirname, '../src');
const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object'
    ? [tree, ...nodes(tree.props?.children)] : [];

function fixture() {
    let slots = [], cursor = 0;
    const navigations = [], dispatches = [];
    const React = {
        Fragment: Symbol('Fragment'),
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        memo: (component) => component,
        useMemo: (factory) => factory(),
        useCallback: (callback) => callback,
        useState(initial) {
            const index = cursor++, current = slots;
            current[index] ??= { value: typeof initial === 'function' ? initial() : initial };
            return [current[index].value, (next) => {
                current[index].value = typeof next === 'function' ? next(current[index].value) : next;
            }];
        },
        useRef(initial) { return slots[cursor++] ??= { current: initial }; },
        useLayoutEffect() {},
    };
    const Button = Symbol('Button'), Multiselect = Symbol('Multiselect'), Image = Symbol('Image');
    const style = new Proxy({}, { get: (_, key) => key });
    const translations = { BUTTON_SEE_ALL: 'See all', MORE_OPTIONS: 'More options' };
    const t = (value, options) => translations[value] ?? options?.defaultValue ?? value;
    const modules = new Map();
    function load(relative) {
        if (modules.has(relative)) return modules.get(relative);
        const filename = path.join(sourceRoot, relative);
        const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: relative.endsWith('.js') ? relative + 'x' : relative,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
        });
        const module = { exports: {} };
        vm.runInNewContext(result.outputText, { module, exports: module.exports, document: { body: {} }, require(name) {
            if (name === 'react') return React;
            if (name === 'react-dom') return { createPortal: (element) => element };
            if (name === 'react-i18next') return { useTranslation: () => ({ t }) };
            if (name === 'i18next') return { t };
            if (name === 'react-aria/useHover') return { useHover: () => ({ hoverProps: {}, isHovered: false }) };
            if (name === 'filter-invalid-dom-props') return { default: (props) => props };
            if (name === 'stremio-router') return { useNavigateWithOrigin: () => ({ navigateWithOrigin: (href) => navigations.push(href) }) };
            if (name === 'react-router') return { useNavigate: () => (href) => navigations.push(href) };
            if (name === 'stremio-router/toPath') return load('router/toPath.ts');
            if (name === 'stremio/core') return { useCore: () => ({ transport: { dispatch: (action) => dispatches.push(action) } }) };
            if (name === 'stremio/common/useTranslate') return () => ({ string: t, catalogTitle: (catalog) => catalog.name });
            if (name === 'stremio/common/useBinaryState') return () => [false, () => {}, () => {}];
            if (name === 'stremio/common/getMetaDetailsHref') return { default: (links) => links?.metaDetailsVideos ?? links?.metaDetailsStreams ?? null };
            if (name === 'stremio/common/CONSTANTS') return { CATALOG_PREVIEW_SIZE: 6, ICON_FOR_TYPE: new Map() };
            if (name === 'stremio/common/browseSourceIdentity') return require('../src/common/browseSourceIdentity');
            if (name === 'stremio/common/interfaceScale') return { getInterfaceRect() {}, getInterfaceScale: () => 1 };
            if (name === 'stremio/components') return { Button };
            if (name === 'stremio/components/Button') return { default: Button };
            if (name === 'stremio/components/Image') return { default: Image };
            if (name === 'stremio/components/Multiselect') return Multiselect;
            if (name === 'stremio/components/MetaItem') return load('components/MetaItem/MetaItem.js');
            if (name === 'stremio/components/ActionMenu') return { default: load('components/ActionMenu/ActionMenu.tsx').default };
            if (name === './MetaRowPlaceholder') return load('components/MetaRow/MetaRowPlaceholder/MetaRowPlaceholder.js');
            if (name === './getMetaItemLabels') return require('../src/components/MetaItem/getMetaItemLabels');
            if (name === './styles') return style;
            if (name.endsWith('.less')) return { __esModule: true, default: style };
            if (name === '@stremio/stremio-icons/react' || name === 'stremio/components/WatchedBadge') return { default: Symbol(name) };
            return createRequire(filename)(name);
        } }, { filename });
        modules.set(relative, module.exports); return module.exports;
    }
    function component(Component, initialProps) {
        const state = [];
        let props = initialProps, tree;
        const render = (next = props) => {
            props = next; slots = state; cursor = 0; tree = Component(props); return tree;
        };
        render(); return { render, get tree() { return tree; } };
    }
    return { load, component, Button, Multiselect, navigations, dispatches };
}

test('Ready and loading catalogue See all links remain keyboard reachable and name their catalogue', () => {
    const f = fixture(), href = '#/discover/https%3A%2F%2Fcatalog.example%2Fmanifest.json/anime/top';
    const Ready = f.load('components/MetaRow/MetaRow.js');
    const Placeholder = f.load('components/MetaRow/MetaRowPlaceholder/MetaRowPlaceholder.js');
    for (const tree of [
        f.component(Ready, { catalog: { name: 'Anime classics', deepLinks: { discover: href }, items: [] } }).tree,
        f.component(Placeholder, { title: 'Anime classics', deepLinks: { discover: href } }).tree,
    ]) {
        const link = nodes(tree).find((node) => node.type === f.Button);
        assert.equal(link.props.href, href, 'The actual source catalogue identity must be preserved');
        assert.equal(link.props.tabIndex ?? 0, 0);
        assert.equal(link.props['aria-label'], 'See all: Anime classics');
        assert.equal(link.props.onClick, undefined, 'Native modified link activation must remain untouched');
    }
});

test('rows without catalogue deep links do not invent a See all destination', () => {
    const f = fixture();
    for (const file of ['components/MetaRow/MetaRow.js', 'components/MetaRow/MetaRowPlaceholder/MetaRowPlaceholder.js']) {
        const tree = f.component(f.load(file), { title: 'Loading catalogue', catalog: { name: 'Loading catalogue', items: [] } }).tree;
        assert.equal(nodes(tree).filter((node) => node.type === f.Button).length, 0);
    }
});

test('both card menu variants are named, tabbable siblings of the primary title link', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    for (const actionMenu of [false, true]) {
        const tree = f.component(MetaItem, { type: 'movie', name: 'A movie', href: '#/detail/movie/tt123', actionMenu,
            options: [{ value: 'details', label: 'Details' }] }).tree;
        const primary = nodes(tree).find((node) => node.type === f.Button);
        const menu = nodes(tree).find((node) => node.props.options);
        assert.equal(menu.props.tabIndex ?? 0, 0);
        assert.equal(menu.props.title, 'More options: A movie · Movie');
        assert.equal(nodes(primary).includes(menu), false, 'The menu must not be nested inside a link');
        if (!actionMenu) {
            assert.equal(menu.props['aria-label'], 'More options: A movie · Movie');
        }
    }
});

test('primary and modified title clicks retain their existing routing semantics', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    const tree = f.component(MetaItem, { type: 'series', name: 'A series', href: '#/detail/series/tt321' }).tree;
    const primary = nodes(tree).find((node) => node.type === f.Button);
    let prevented = 0;
    primary.props.onClick({ button: 0, currentTarget: {}, preventDefault() { prevented++; } });
    assert.equal(prevented, 1); assert.deepEqual(f.navigations, ['#/detail/series/tt321']);
    for (const changed of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
        primary.props.onClick({ button: 0, currentTarget: {}, ...changed, preventDefault() { assert.fail('Modified/cancelled click was intercepted'); } });
    }
    assert.equal(f.navigations.length, 1);
});

test('a reachable Continue Watching menu keeps native open, Escape and focus-return behavior', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    const tree = f.component(MetaItem, { name: 'Continue title', href: '#/detail/series/tt321', actionMenu: true,
        options: [{ value: 'play', label: 'Resume' }, { value: 'dismiss', label: 'Dismiss' }] }).tree;
    const node = nodes(tree).find((item) => item.props.options);
    const h = f.component(node.type, node.props);
    let focus = 0, prevented = 0;
    const trigger = nodes(h.tree).find((item) => item.type === 'button');
    assert.equal(trigger.props.type, 'button');
    assert.equal(trigger.props.tabIndex ?? 0, 0);
    assert.equal(trigger.props['aria-label'], 'More options: Continue title · Title');
    trigger.props.ref.current = { closest: () => null, focus() { focus++; } };
    trigger.props.onClick(); h.render();
    assert.equal(nodes(h.tree).find((item) => item.type === 'button').props['aria-expanded'], true);
    const menu = nodes(h.tree).find((item) => item.props.role === 'menu');
    assert.deepEqual(nodes(menu).filter((item) => item.props.role === 'menuitem').map((item) => item.props['data-value']), ['play', 'dismiss']);
    menu.props.onKeyDown({ key: 'Escape', preventDefault() { prevented++; } }); h.render();
    assert.equal(nodes(h.tree).some((item) => item.props.role === 'menu'), false);
    assert.equal(prevented, 1); assert.equal(focus, 1);
});

test('library card menu selections dispatch only the displayed synthetic title identity', () => {
    const f = fixture(), LibItem = f.load('components/LibItem/LibItem.js');
    const lib = f.component(LibItem, { _id: 'fixture-title', type: 'movie', name: 'Fixture movie', watched: false,
        removable: true, progress: 42, notifications: { items: {} }, actionMenu: true,
        deepLinks: { metaDetailsStreams: '#/detail/movie/fixture-title', player: '#/player/fixture-title' } }).tree;
    const card = f.component(lib.type, lib.props).tree;
    const menu = nodes(card).find((node) => node.props.options);
    menu.props.onSelect({ value: 'play', nativeEvent: {}, reactEvent: {} });
    assert.deepEqual(f.navigations, ['/player/fixture-title']);
    menu.props.onSelect({ value: 'dismiss', nativeEvent: {}, reactEvent: {} });
    assert.deepEqual(f.dispatches.map((action) => [action.args.action, action.args.args]), [
        ['RewindLibraryItem', 'fixture-title'], ['DismissNotificationItem', 'fixture-title'],
    ]);
});


test('Continue Watching exposes a native Resume link outside the Details link', () => {
    const f = fixture(), LibItem = f.load('components/LibItem/LibItem.js');
    const playerHref = '#/player/fixture-stream/fixture-meta/movie/fixture-title/fixture-title';
    const props = { _id: 'fixture-title', type: 'movie', name: 'Fixture movie', progress: 42,
        notifications: { items: {} }, deepLinks: { metaDetailsStreams: '#/detail/movie/fixture-title', player: playerHref } };
    const lib = f.component(LibItem, props).tree;
    const card = f.component(lib.type, lib.props).tree;
    const links = nodes(card).filter(node => node.type === f.Button && typeof node.props.href === 'string');
    const resume = links.find(node => node.props.href === playerHref);
    assert.ok(resume, 'Resume must have its own native player destination');
    assert.equal(resume.props['aria-label'], 'Resume Fixture movie · Movie');
    assert.equal(resume.props.tabIndex ?? 0, 0);
    assert.equal(resume.props.onClick, undefined, 'Native primary, keyboard and modified activation should reach the shared Link unchanged');
    assert.equal(resume.props.onAuxClick, undefined);
    const details = links.find(node => node.props.href === props.deepLinks.metaDetailsStreams);
    assert.ok(details);
    assert.equal(nodes(details).includes(resume), false, 'Do not nest interactive links');
    assert.deepEqual(f.navigations, [], 'Rendering a Resume destination must not start playback');
});

test('cards with no saved progress or player link do not expose a misleading Resume action', () => {
    const f = fixture(), LibItem = f.load('components/LibItem/LibItem.js');
    for (const extra of [{ progress: 0, deepLinks: { player: '#/player/fixture-title' } }, { progress: 20, deepLinks: {} }]) {
        const lib = f.component(LibItem, { _id: 'fixture-title', type: 'movie', name: 'Fixture movie', notifications: { items: {} }, ...extra }).tree;
        const card = f.component(lib.type, lib.props).tree;
        assert.equal(nodes(card).some(node => node.type === f.Button && node.props.className === 'play-icon-layer'), false);
    }
});


test('Resume retains the existing internal-navigation guard for malformed or external provider links', () => {
    const f = fixture(), LibItem = f.load('components/LibItem/LibItem.js');
    for (const player of ['https://foreign.example/player', '//foreign.example/player', '#//foreign.example/player',
        '#https://foreign.example/player', 'javascript:alert(1)']) {
        const lib = f.component(LibItem, { _id: 'fixture', name: 'Fixture movie', progress: 10,
            notifications: { items: {} }, deepLinks: { player } }).tree;
        const card = f.component(lib.type, lib.props).tree;
        const resume = nodes(card).find(node => node.type === f.Button && node.props['aria-label'] === 'Resume Fixture movie · Title');
        assert.ok(resume);
        assert.equal(resume.props.href, '#/', 'A provider player link cannot become external on a modified click');
    }
});


test('equal-name cards expose supplied release and type while retaining distinct destinations', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    const cases = [
        { id: 'edition-a', type: 'movie', releaseInfo: '1987', label: 'The Crossing · 1987 · Movie' },
        { id: 'edition-b', type: 'movie', releaseInfo: '2024', label: 'The Crossing · 2024 · Movie' },
        { id: 'series-a', type: 'series', releaseInfo: '2024', label: 'The Crossing · 2024 · Series' },
        { id: 'anime-a', type: 'anime', releaseInfo: '2024', label: 'The Crossing · 2024 · Anime' },
    ];
    const labels = [];
    for (const row of cases) {
        const href = '#/detail/' + row.type + '/' + encodeURIComponent('qa-ent:' + row.id);
        const tree = f.component(MetaItem, { ...row, name: 'The Crossing', href }).tree;
        const link = nodes(tree).find(node => node.type === f.Button);
        assert.equal(link.props['aria-label'], row.label);
        assert.equal(link.props.title, row.label);
        assert.equal(link.props.href, href);
        labels.push(link.props['aria-label']);
        link.props.onClick({ button: 0, currentTarget: {}, preventDefault() {} });
        assert.equal(f.navigations.at(-1), href, 'A same-name sibling must not substitute another opaque ID');
    }
    assert.equal(new Set(labels).size, 4);
});

test('release and type are visible card text with bidi containment independent of artwork', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    const text = tree => Array.isArray(tree) ? tree.map(text).join('')
        : tree && typeof tree === 'object' ? text(tree.props?.children)
        : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';
    for (const poster of [undefined, '/owned-valid.svg', '/owned-missing.svg']) {
        const tree = f.component(MetaItem, { name: 'العودة 2024 — Echo', type: 'anime', releaseInfo: '2006',
            poster, href: '#/detail/anime/qa-ent%3Aarabic' }).tree;
        const label = nodes(tree).find(node => node.props.className === 'title-name');
        const metadata = nodes(tree).find(node => node.props.className === 'metadata-label');
        const link = nodes(tree).find(node => node.type === f.Button);
        assert.equal(label.props.dir, 'auto');
        assert.equal(text(label), 'العودة 2024 — Echo');
        assert.equal(metadata.props.dir, 'ltr');
        assert.equal(text(metadata), '2006 · Anime');
        assert.equal(nodes(metadata).find(node => node.type === 'bdi').props.dir, 'auto');
        assert.equal(link.props['aria-label'], 'العودة 2024 — Echo · 2006 · Anime');
    }
});

test('card fallback labels preserve missing release data and explicit caller naming', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    const props = { name: 'Echo 1999', type: 'movie', href: '#/detail/movie/qa-ent%3Amissing',
        releaseInfo: null, released: '2010-01-01T00:00:00Z' };
    const ordinary = f.component(MetaItem, props).tree;
    assert.equal(nodes(ordinary).find(node => node.type === f.Button).props['aria-label'], 'Echo 1999 · Movie');
    assert.equal(nodes(ordinary).some(node => node.type === 'bdi'), false);
    const explicit = f.component(MetaItem, { ...props, 'aria-label': 'Open the selected saved edition' }).tree;
    const link = nodes(explicit).find(node => node.type === f.Button);
    assert.equal(link.props['aria-label'], 'Open the selected saved edition');
    assert.equal(link.props.href, props.href);
});
