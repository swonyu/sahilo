const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');

const filename = require.resolve('../src/routes/Library/Library');
const source = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
}).code;
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];
const text = tree => !tree || typeof tree === 'boolean' ? '' : typeof tree !== 'object' ? String(tree)
    : tree.children.flat(Infinity).map(text).join(' ');
const titles = tree => nodes(tree).filter(node => node.type === 'LibItem').map(node => node.props.name);
const items = [
    { _id: 'movie-1', name: 'Amélie', type: 'movie', progress: 0.4, deepLinks: { player: 'stremio:///player/one' } },
    { _id: 'series-1', name: 'Spider-Man: The Series', type: 'series', progress: 0 },
    { _id: 'movie-2', name: 'الأَمِير الصغير', type: 'movie', progress: 0 },
];

function harness({ catalog = items, nextPage = null, selectedType = null, selected = true, model = 'library', active = true, search = '?sort=lastwatched', initialAccountId = 'account-a', persistedAccountId = null } = {}) {
    let state = {
        selected: selected ? { request: { page: 1, sort: 'lastwatched', type: selectedType } } : null,
        catalog,
        selectable: {
            nextPage,
            types: [
                { type: null, selected: selectedType === null, deepLinks: { library: '/library?sort=lastwatched' } },
                { type: 'movie', selected: selectedType === 'movie', deepLinks: { library: '/library/movie?sort=lastwatched' } },
            ],
            sorts: [],
        },
    };
    let accountId = initialAccountId, auth = initialAccountId ? { user: { _id: 'upstream-a' } } : null, currentModel = model;
    let cursor = 0, slots = [], pending = [], tree, dirty, loads = 0, focusCount = 0;
    const navigations = [], navigationOptions = [], params = new URLSearchParams(search);
    const setParams = (updater) => {
        const next = updater(new URLSearchParams(params));
        for (const key of Array.from(params.keys())) params.delete(key);
        for (const [key, value] of next) params.append(key, value);
        location = { ...location, search: params.size ? '?' + params : '', key: 'local-search-' + params.get('title') };
        dirty = true;
    };
    let location = { pathname: `/${model === 'library' ? 'library' : 'continuewatching'}${selectedType ? '/' + selectedType : ''}`, search };
    const react = {
        createElement(type, props, ...children) { return { type, props: props || {}, children }; },
        useState(value) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = { value: typeof value === 'function' ? value() : value };
            return [slots[index].value, next => {
                next = typeof next === 'function' ? next(slots[index].value) : next;
                if (!Object.is(next, slots[index].value)) { slots[index].value = next; dirty = true; }
            }];
        },
        useRef(value) { const index = cursor++; if (!(index in slots)) slots[index] = { current: value }; return slots[index]; },
        useMemo(fn, deps) {
            const index = cursor++, previous = slots[index];
            if (!previous || deps.some((value, offset) => !Object.is(value, previous.deps[offset]))) slots[index] = { deps, value: fn() };
            return slots[index].value;
        },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useEffect(fn, deps) {
            const index = cursor++, previous = slots[index];
            if (!previous || deps.some((value, offset) => !Object.is(value, previous.deps[offset]))) pending.push(() => {
                previous?.cleanup?.(); slots[index] = { deps, cleanup: fn() };
            });
        },
    };
    react.useLayoutEffect = react.useEffect;
    let Library;
    const mod = { exports: {} };
    vm.runInNewContext(source, { URLSearchParams, module: mod, exports: mod.exports, require(name) {
        if (name === 'react') return react;
        if (name === 'prop-types' || name === 'classnames') return require(name);
        if (name === 'react-router') return { useLocation: () => location, useParams: () => ({ type: location.pathname.split('/')[2] }), useNavigate: () => (value, options) => { navigations.push(value); navigationOptions.push(options); } };
        if (name === 'react-router-dom') return { useSearchParams: () => [params, setParams] };
        if (name === 'stremio/core/accountStorage') return { getActiveAccountId: () => persistedAccountId };
        if (name === 'stremio/common/useBrowseMemory') return () => ({ capture() {}, cancelRestore() {} });
        if (name === 'stremio/common/browseRouteIdentity') return require('../src/common/browseRouteIdentity');
        if (name === 'react-i18next') return { useTranslation: () => ({ t: value => value, i18n: { language: 'en' } }) };
        if (name === 'stremio-router/toPath') return { default: value => value };
        if (name === 'stremio/common') return {
            useProfile: () => ({ auth }), useNotifications: () => ({ items: {} }),
            useOnScrollToBottom: callback => callback,
            withCoreSuspender(component) { Library = component; return component; },
        };
        if (name === 'stremio/common/useWorkspaceAccess') return { default: () => accountId ? { accountId } : null };
        if (name === 'stremio/common/useRouteFocused') return { useRouteActive: () => active };
        if (name === 'stremio/components') return Object.fromEntries(['Button', 'DelayedRenderer', 'Chips', 'Image', 'MainNavBars', 'LibItem', 'MultiselectMenu'].map(value => [value, value]));
        if (name === 'stremio/routes/NotFound') return 'NotFound';
        if (name === './Placeholder') return { default: 'Placeholder' };
        if (name === './styles') return new Proxy({}, { get: (_, key) => key });
        if (name === './useLibrary') return () => [state, () => { loads++; }];
        if (name === './useSelectableInputs') return () => [{ options: state.selectable.types.map(entry => ({ value: entry.deepLinks.library, label: entry.type || 'All' })), value: state.selectable.types.find(entry => entry.selected)?.deepLinks.library, onSelect: value => navigations.push(value) }, { options: [], selected: [] }, state.selectable.nextPage];
        if (name === '/assets/images/empty.png') return 'empty.png';
        throw new Error(`Unexpected dependency: ${name}`);
    } }, { filename });
    const render = () => {
        for (let pass = 0; pass < 5; pass++) {
            cursor = 0; pending = []; dirty = false; tree = Library({ model: currentModel });
            for (const node of nodes(tree)) if (node.type === 'input' && node.props.ref) node.props.ref.current = { focus() { focusCount++; } };
            pending.forEach(fn => fn());
            if (!dirty) return tree;
        }
        throw new Error('Render did not settle');
    };
    return {
        render, navigations, navigationOptions,
        search(value) {
            const input = nodes(tree).find(node => node.type === 'input' && node.props.type === 'search');
            assert.ok(input, 'Library exposes a labelled title search');
            input.props.onChange({ target: { value } }); return render();
        },
        setState(values) { state = { ...state, ...values }; return render(); },
        hydrateWorkspace(value) { accountId = value; return render(); },
        setAccount(value) { accountId = value; auth = value ? { user: { _id: value } } : null; return render(); },
        setModel(value) { currentModel = value; return render(); },
        setActive(value) { active = value; return render(); },
        setLocation(value) { location = value; return render(); },
        get loads() { return loads; }, get focusCount() { return focusCount; },
    };
}

test('late Library defaults cannot steal another route or a newer type selection', () => {
    const h = harness({ selected: false, active: false, search: '' });
    h.render();
    h.setState({ selected: { request: { page: 1, type: null, sort: 'lastwatched' } } });
    assert.equal(h.navigations.length, 0, 'a cached inactive Library must not navigate');
    h.setActive(true);
    assert.deepEqual(h.navigations, ['/library?sort=lastwatched']);
    assert.equal(h.navigationOptions[0].replace, true, 'automatic defaults must not add a Back-history entry');
    h.setLocation({ pathname: '/library', search: '?sort=lastwatched' });
    h.setState({ selected: { request: { page: 1, type: null, sort: 'lastwatched' } } });
    assert.equal(h.navigations.length, 1, 'already canonical paths do not navigate again');
    h.setLocation({ pathname: '/library/movie', search: '' });
    h.setState({ selected: { request: { page: 1, type: null, sort: 'lastwatched' } } });
    assert.equal(h.navigations.length, 1, 'an old All-types response cannot overwrite the new movie URL');
});

test('actual Library searches Unicode titles without changing order or item actions', () => {
    const h = harness(); let tree = h.render();
    assert.deepEqual(titles(tree), items.map(item => item.name));
    tree = h.search('  AMELIE ');
    assert.deepEqual(titles(tree), ['Amélie']);
    const card = nodes(tree).find(node => node.type === 'LibItem');
    assert.equal(card.props.progress, 0.4); assert.equal(card.props.deepLinks, items[0].deepLinks);
    assert.equal(card.props.removable, true); assert.equal(card.props.detailsVideosFirst, true);
    assert.deepEqual(titles(h.search('series spider man')), ['Spider-Man: The Series']);
    assert.deepEqual(titles(h.search('الأمير')), ['الأَمِير الصغير']);
    assert.equal(h.loads, 0, 'typing must not drain the core library in the background');
});

test('clear and Escape restore all loaded titles and return focus to search', () => {
    const h = harness(); h.render(); let tree = h.search('not here');
    assert.match(text(tree), /No matching titles/);
    const clear = nodes(tree).find(node => node.props['aria-label'] === 'Clear title search');
    assert.ok(clear); clear.props.onClick(); tree = h.render();
    assert.deepEqual(titles(tree), items.map(item => item.name)); assert.equal(h.focusCount, 1);
    tree = h.search('Amelie'); let prevented = false;
    nodes(tree).find(node => node.type === 'input').props.onKeyDown({ key: 'Escape', preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.deepEqual(titles(h.render()), items.map(item => item.name));
});

test('blank searches preserve the core order and a real type change keeps the search local', () => {
    const h = harness(); h.render();
    assert.deepEqual(titles(h.search('   ')), items.map(item => item.name));
    let tree = h.search('spider');
    const type = nodes(tree).find(node => node.type === 'MultiselectMenu');
    h.navigations.length = 0;
    type.props.onSelect('/library/series?sort=lastwatched');
    assert.deepEqual(h.navigations, ['/library/series?sort=lastwatched&title=spider']);
    tree = h.setState({ selected: { request: { page: 1, sort: 'lastwatched', type: 'series' } }, catalog: [items[1]] });
    assert.equal(nodes(tree).find(node => node.type === 'input').props.value, 'spider');
    assert.deepEqual(titles(tree), ['Spider-Man: The Series']);
    assert.match(text(tree), /1 match in 1 title/);
    assert.doesNotMatch(text(tree), /loaded|Load more/);
    assert.equal(h.loads, 0);
});

test('partial-search results report loaded scope and retain explicit core pagination when no cards match', () => {
    const h = harness({ nextPage: { deepLinks: { library: '/library?page=2' } } });
    h.render(); let tree = h.search('new arrival');
    assert.match(text(tree), /0 matches in 3 loaded titles/);
    const load = nodes(tree).find(node => node.type === 'button' && node.children.includes('Load more titles'));
    assert.ok(load); load.props.onClick(); assert.equal(h.loads, 1);
    tree = h.setState({ catalog: [...items, { _id: 'new', name: 'New Arrival' }] });
    assert.deepEqual(titles(tree), ['New Arrival']);
    assert.match(text(tree), /1 match in 4 loaded titles/);
});

test('empty library, empty type and search miss offer different recovery actions', () => {
    let h = harness({ catalog: [] }); let tree = h.render();
    assert.match(text(tree), /Your library is empty/);
    assert.ok(nodes(tree).some(node => node.props.href === '#/discover'));
    h = harness({ catalog: [], selectedType: 'movie' }); tree = h.render();
    assert.match(text(tree), /No titles in this type/);
    const reset = nodes(tree).find(node => node.type === 'button' && node.children.includes('Show all types'));
    assert.ok(reset); h.navigations.length = 0; reset.props.onClick();
    assert.deepEqual(h.navigations, ['/library?sort=lastwatched'], 'type reset uses core link, preserving sort');
    h = harness({ catalog: [], model: 'continue_watching' }); tree = h.render();
    assert.match(text(tree), /Nothing to continue watching/);
    assert.match(text(tree), /Start a movie or episode/);
});

test('search clears when account or Library model changes and signed-out state remains gated', () => {
    const h = harness(); h.render(); h.search('Amelie');
    assert.deepEqual(titles(h.setAccount('account-b')), items.map(item => item.name));
    h.search('Amelie'); const tree = h.setModel('continue_watching');
    assert.deepEqual(titles(tree), items.map(item => item.name));
    assert.ok(nodes(tree).filter(node => node.type === 'LibItem').every(node => !node.props.removable && !node.props.detailsVideosFirst));
    const signedOut = h.setAccount(null);
    assert.ok(nodes(signedOut).some(node => node.type === 'Placeholder'));
    assert.equal(nodes(signedOut).some(node => node.type === 'input' || node.type === 'LibItem'), false);
});

test('loading does not claim an empty library or a zero-title total', () => {
    const h = harness({ selected: false, catalog: [] }); const tree = h.render();
    assert.ok(nodes(tree).some(node => node.type === 'DelayedRenderer'));
    assert.doesNotMatch(text(tree), /Your library is empty|0 titles/);
});

test('a remounted Library restores its title query from browser history without requesting pages', () => {
    const h = harness({ search: '?sort=lastwatched&title=Amelie' });
    const tree = h.render();
    assert.deepEqual(titles(tree), ['Amélie']);
    assert.equal(nodes(tree).find(node => node.type === 'input').props.value, 'Amelie');
    assert.equal(h.loads, 0);
    assert.equal(h.navigations.length, 0, 'canonical defaults preserve the local search query');
});

test('a stale same-type model cannot replace a newer requested sort or title filter', () => {
    const h = harness({ search: '?sort=name&title=Amelie' });
    h.render();
    assert.deepEqual(h.navigations, [], 'wait for the requested sort before canonicalizing defaults');
});
test('workspace hydration preserves the query for an already established website account', () => {
    const h = harness({ search: '?sort=lastwatched&title=Amelie', initialAccountId: null, persistedAccountId: 'account-a' });
    h.render();
    const tree = h.hydrateWorkspace('account-a');
    assert.equal(nodes(tree).find(node => node.type === 'input').props.value, 'Amelie');
    assert.deepEqual(titles(tree), ['Amélie']);
    assert.deepEqual(h.navigations, []);
});
