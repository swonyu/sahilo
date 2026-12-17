const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const picks = require('../src/routes/Addons/freeAddonPicks');
const capabilities = require('../src/routes/Addons/addonCapabilities');
const { getPublicAddonShareUrl } = require('../src/routes/Addons/addonSharePolicy');
const styles = new Proxy({}, { get: (_target, name) => name });
function load(file, mocks, globals = {}) {
    const filename = require.resolve(file);
    const code = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
        configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
    }).code;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, require(name) {
        if (name in mocks) return mocks[name];
        throw new Error(`Unexpected dependency: ${name}`);
    }, URL, URLSearchParams, ...globals }, { filename });
    return mod.exports;
}
const FreeAddons = load('../src/routes/Addons/FreeAddons', {
    react: React, 'prop-types': require('prop-types'), './freeAddonPicks': picks, './addonCapabilities': capabilities, './styles': styles,
});
function elements(tree) {
    const result = [];
    const visit = node => { if (React.isValidElement(node)) { result.push(node); React.Children.forEach(node.props.children, visit); } };
    visit(tree); return result;
}

test('verified starters and optional browsing preserve the earlier discoveries and private setup boundary', () => {
    assert.equal(picks.length, 25);
    assert.equal(picks.filter(p => !p.group).length, 20);
    assert.equal(new Set(picks.map(p => p.family)).size, 24);
    assert.equal(picks.filter(p => p.transportUrl).length, 21);
    assert.equal(picks.filter(p => p.setupUrl).length, 4);
    assert.equal(new Set(picks.map(p => p.transportUrl || p.setupUrl)).size, 25);
    for (const pick of picks) {
        assert.notEqual(Boolean(pick.transportUrl), Boolean(pick.setupUrl), 'each choice has exactly one explicit action');
        const destination = pick.transportUrl || pick.setupUrl;
        const url = new URL(destination);
        assert.equal(url.protocol, 'https:'); assert.equal(url.username + url.password, '');
        assert.equal(url.search + url.hash, '');
        if (pick.transportUrl) assert.ok(url.pathname.endsWith('/manifest.json'));
        else assert.ok(['/', '/configure'].includes(url.pathname), 'setup links contain no private configuration');
        assert.equal(getPublicAddonShareUrl(destination), pick.group ? destination : null, 'sharing remains an exact reviewed public allowlist');
        assert.equal(pick.resources.includes('stream'), pick.id === 'org.stremio.watchhub', 'only external WatchHub offers declare stream resources');
    }
    const subpool = picks.find(p => p.family === 'SubPool');
    assert.equal(subpool.transportUrl, 'https://subpool-diavelin.vercel.app/languages=en&ui=en&max=10&gd=1&tdb=1/manifest.json');
    assert.match(subpool.description, /English.*Arabic is not included/);
    const subsense = new URL(picks.find(p => p.family === 'SubSense').transportUrl);
    assert.deepEqual(JSON.parse(decodeURIComponent(subsense.pathname.split('/')[1])), { languages: ['eng', 'ara'], maxSubtitles: 10 });
    assert.ok(picks.filter(p => p.family === 'Xtra').every(p => p.transportUrl.includes('/presets/')));
});

test('production disclosure is collapsed, searchable by capability and contains no automatic resources', () => {
    const tree = FreeAddons({ search: '', onReview() { throw new Error('must not review on render'); } });
    assert.equal(tree.type, 'details'); assert.equal(tree.props.open, undefined);
    const html = renderToStaticMarkup(tree);
    assert.match(html, /Source suggestions/);
    assert.match(html, /Start here/);
    assert.match(html, /Optional browsing \(3\)/);
    assert.match(html, /More catalogues and subtitles \(20\)/);
    assert.ok(elements(tree).filter(n => n.type === 'details').every(n => n.props.open === undefined));
    assert.match(html, /providers receive your IP address and requested IDs/);
    assert.match(html, /Open setup visits the provider in a new tab and shares your IP address/);
    assert.match(html, /installation stays separate/);
    assert.equal(elements(tree).filter(n => n.type === 'button').length, 21);
    assert.equal(elements(tree).filter(n => n.type === 'a').length, 4);
    assert.equal(elements(tree).some(n => ['img', 'iframe', 'script', 'link', 'video', 'audio', 'source', 'object', 'embed'].includes(n.type)), false);
    const subtitles = FreeAddons({ search: 'subtitles Arabic', onReview() {} });
    assert.equal(elements(subtitles).filter(n => n.type === 'button').length, 4);
    assert.ok(elements(subtitles).filter(n => n.type === 'details').every(n => n.props.open === true), 'search results reveal their groups');
    // SubPool explicitly says Arabic is not included: searching it must not conceal that limit.
    assert.match(renderToStaticMarkup(subtitles), /Arabic is not included/);
    const empty = FreeAddons({ search: 'no-such-provider-9284', onReview() {} });
    assert.equal(elements(empty).filter(n => ['button', 'a'].includes(n.type)).length, 0);
    assert.match(renderToStaticMarkup(empty), /role="status"/);
    const keyless = FreeAddons({ search: 'keyless subtitles', onReview() {} });
    assert.equal(elements(keyless).filter(n => n.type === 'button').length, 0);
    assert.equal(elements(keyless).filter(n => n.type === 'a').length, 1);
    assert.match(renderToStaticMarkup(keyless), /SubMaker/);
});

test('every production review control sends only its exact manifest URL when explicitly clicked', () => {
    const calls = [];
    const tree = FreeAddons({ search: '', onReview: url => calls.push(url) });
    assert.deepEqual(calls, []);
    const buttons = elements(tree).filter(n => n.type === 'button');
    const reviews = picks.filter(p => p.transportUrl);
    buttons.forEach((button, index) => {
        assert.equal(button.props.type, 'button');
        assert.equal(button.props['aria-label'], `Review add-on: ${reviews[index].name}`);
        button.props.onClick(); assert.equal(calls.at(-1), reviews[index].transportUrl);
    });
    assert.equal(calls.length, 21);
});

test('new choices retain documented free-function, privacy and setup limits', () => {
    const byFamily = name => picks.find(p => p.family === name);
    const kids = byFamily('Kids Content');
    assert.equal(kids.transportUrl, 'https://stremio-kids-addon.onrender.com/manifest.json');
    assert.match(kids.description, /US age ratings/);
    assert.match(kids.description, /No streams or parental controls/);
    assert.match(kids.description, /30 seconds/);
    const dual = byFamily('Dual Subtitles');
    assert.equal(dual.setupUrl, 'https://stremio-dual-subtitles.vercel.app/');
    assert.match(dual.description, /no account or API key/);
    assert.match(dual.description, /analytics/);
    assert.doesNotMatch(dual.description, /Arabic/i, 'documentation does not establish Arabic coverage');
    const submaker = byFamily('SubMaker');
    assert.equal(submaker.setupUrl, 'https://submaker.elfhosted.com/');
    assert.match(submaker.description, /No-Translation Mode with keyless subtitle sources/);
    assert.match(submaker.description, /optional and may cost money/);
    const discover = byFamily('TMDB Discover+');
    assert.equal(discover.setupUrl, 'https://tmdb-discover-plus.elfhosted.com/');
    assert.match(discover.description, /Requires your own TMDB developer key/);
    assert.match(discover.description, /free for noncommercial use with attribution/);
    assert.match(discover.description, /saved configuration private/);
    const metadata = byFamily('AIOMetadata');
    assert.equal(metadata.setupUrl, 'https://aiometadata.elfhosted.com/configure');
    assert.match(metadata.description, /default provider keys supplied; no streams/);
    assert.match(metadata.description, /Paid hosting, account connections and AI services are not required/);
    assert.match(metadata.description, /saved configuration private/);
});

test('setup controls are explicit safe external links and never invoke the review action', () => {
    const calls = [];
    const tree = FreeAddons({ search: '', onReview: url => calls.push(url) });
    const links = elements(tree).filter(n => n.type === 'a');
    const setup = picks.filter(p => p.setupUrl);
    assert.equal(links.length, 4);
    links.forEach((link, index) => {
        assert.equal(link.props.href, setup[index].setupUrl);
        assert.equal(link.props.target, '_blank');
        assert.equal(link.props.rel, 'noopener noreferrer');
        assert.equal(link.props.children, 'Open setup');
        assert.equal(link.props['aria-label'], `Open setup: ${setup[index].name} (opens in a new tab)`);
        assert.equal(link.props.onClick, undefined);
        assert.equal(link.props.onFocus, undefined);
        assert.equal(link.props.onMouseEnter, undefined);
        assert.equal(link.props.onPointerEnter, undefined);
    });
    assert.deepEqual(calls, []);
});

test('synthetic mount and effect flush never contact providers or navigate', () => {
    const contacts = [], effects = [];
    const reject = kind => function () { contacts.push(kind); throw new Error(`Unexpected ${kind}`); };
    const Section = load('../src/routes/Addons/FreeAddons', {
        react: { ...React, useEffect: fn => effects.push(fn), useLayoutEffect: fn => effects.push(fn) },
        'prop-types': require('prop-types'), './freeAddonPicks': picks,
        './addonCapabilities': capabilities, './styles': styles,
    }, {
        fetch: reject('fetch'), XMLHttpRequest: reject('XMLHttpRequest'), WebSocket: reject('WebSocket'),
        Image: reject('Image'), navigator: { sendBeacon: reject('sendBeacon') },
        window: { open: reject('window.open'), location: { assign: reject('location.assign'), replace: reject('location.replace') } },
    });
    const tree = Section({ search: '', onReview: reject('review') });
    renderToStaticMarkup(tree);
    effects.forEach(effect => effect());
    assert.deepEqual(contacts, []);
});

function pageHarness(owner, { language = 'en', website = true, installed = [] } = {}) {
    let cursor = 0, pendingEffects = [], query = new URLSearchParams('keep=value'), params = {};
    const slots = [], dispatches = [], reviews = [];
    const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
    const react = { ...React,
        useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial;
            return [slots[i], value => { slots[i] = value; }]; },
        useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
        useCallback(fn) { return fn; }, useRef() { return { current: null }; },
        useLayoutEffect(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i], deps)) { slots[i] = deps; pendingEffects.push(fn); } },
    };
    const Details = () => null, Search = () => null;
    const noop = () => null;
    const mocks = {
        react, 'stremio/common/sourceLabel': { sourceLabel: v => v }, 'react-router': { useParams: () => params },
        'react-router-dom': { useSearchParams: () => [query] }, classnames: () => '',
        'react-i18next': { useTranslation: () => ({ t: k => k, i18n: { language } }) },
        '@stremio/stremio-icons/react': { default: noop },
        'stremio/core': { useCore: () => ({ transport: { dispatch: v => dispatches.push(v) } }) },
        'stremio/common': { usePlatform: () => ({}), useBinaryState: () => [false, noop, noop], withCoreSuspender: v => v },
        'stremio/components': { AddonDetailsModal: Details, Image: noop, MainNavBars: noop, ModalDialog: noop,
            SearchBar: Search, SharePrompt: noop, TextInput: noop, MultiselectMenu: noop },
        'stremio/common/Toast/useToast': () => ({}), './addonCapabilities': capabilities,
        './addonSharePolicy': { getPublicAddonShareUrl }, 'stremio/components/AddonDetailsModal/receivesWatchActivity': () => false,
        './FreeAddons': FreeAddons, './Addon': noop,
        './useInstalledAddons': () => ({ selected: null, selectable: { types: [] }, catalog: installed }),
        './useRemoteAddons': () => ({ selected: null }), './useSelectableInputs': () => [], './styles': styles,
        './AddonPlaceholder': { AddonPlaceholder: noop },
        'stremio/common/useWorkspaceAccess': { default: () => ({ atlas: owner }) },
        'stremio/core/accountStorage': { isWebsiteAccount: () => website },
    };
    // Use the real URL hook; query updates must preserve unrelated parameters.
    mocks['./useAddonDetailsTransportUrl'] = load('../src/routes/Addons/useAddonDetailsTransportUrl', {
        react, 'react-router-dom': { useSearchParams: () => [query, next => { query = next; reviews.push(next.get('addon')); }] },
    });
    const Page = load('../src/routes/Addons/Addons', mocks);
    function render() { cursor = 0; pendingEffects = []; const tree = Page(); pendingEffects.forEach(fn => fn()); return elements(tree); }
    return { render, Details, Search, dispatches, reviews, get query() { return query; },
        changeRoute() { params = { type: 'community' }; } }; 
}
for (const owner of [true, false]) test(`actual Addons ${owner ? 'owner' : 'read-only viewer'} review keeps search and never installs`, () => {
    const h = pageHarness(owner); h.render();
    let nodes = h.render();
    nodes.find(n => n.type === h.Search).props.onChange({ currentTarget: { value: 'documentary' } });
    nodes = h.render();
    const section = nodes.find(n => n.type === FreeAddons);
    const review = elements(FreeAddons(section.props)).find(n => n.type === 'button');
    assert.ok(review); review.props.onClick();
    h.render(); nodes = h.render();
    assert.equal(nodes.find(n => n.type === h.Search).props.value, 'documentary');
    assert.equal(nodes.find(n => n.type === h.Details).props.transportUrl, h.query.get('addon'));
    assert.equal(h.query.get('keep'), 'value'); assert.equal(h.reviews.length, 1);
    assert.deepEqual(h.dispatches, []);
    nodes.find(n => n.type === h.Details).props.onCloseRequest();
    h.render(); nodes = h.render();
    assert.equal(h.query.has('addon'), false); assert.equal(h.query.get('keep'), 'value');
    assert.equal(nodes.find(n => n.type === h.Search).props.value, 'documentary');
    assert.deepEqual(h.dispatches, []);
});

test('changing the Addons route still resets its search', () => {
    const h = pageHarness(true); h.render();
    h.render().find(n => n.type === h.Search).props.onChange({ currentTarget: { value: 'subtitles' } });
    assert.equal(h.render().find(n => n.type === h.Search).props.value, 'subtitles');
    h.changeRoute(); h.render();
    assert.equal(h.render().find(n => n.type === h.Search).props.value, '');
    assert.deepEqual(h.dispatches, []);
});


test('the initial recommendation list stays small and states tested capability limits', () => {
    assert.deepEqual(picks.filter(p => p.group === 'starter').map(p => p.id), ['com.linvo.cinemeta', 'org.stremio.opensubtitlesv3']);
    assert.match(picks.find(p => p.id === 'org.stremio.opensubtitlesv3').description, /may have neither language/);
    const offers = picks.find(p => p.id === 'org.stremio.watchhub');
    assert.match(offers.description, /External provider offers/);
    assert.match(offers.description, /rental, purchase or subscription/);
    assert.match(offers.description, /Availability varies by country/);
    assert.match(picks.find(p => p.id === 'community.anime.kitsu').description, /mature titles/);
    assert.match(picks.find(p => p.id === 'com.linvo.stremiochannels').description, /where supported/);
    assert.doesNotMatch(picks.find(p => p.id === 'com.linvo.stremiochannels').description, /personal app/);
    const website = renderToStaticMarkup(FreeAddons({ search: '', onReview() {}, serverAddons: true }));
    assert.doesNotMatch(website, /YouTube channels/);
    assert.match(website, /Optional browsing \(2\)/);
});

test('an installed recommendation reviews the existing configuration without duplicating or exposing its URL', () => {
    const calls = [];
    const installed = { transportUrl: 'https://private.invalid/FAKE-CONFIG/manifest.json', manifest: { id: 'com.linvo.cinemeta' } };
    const tree = FreeAddons({ search: 'Cinemeta', onReview: value => calls.push(value), installedAddons: [installed] });
    assert.deepEqual(calls, []);
    const html = renderToStaticMarkup(tree);
    assert.match(html, /Already installed/);
    assert.doesNotMatch(html, /FAKE-CONFIG|private.invalid/);
    const review = elements(tree).find(n => n.type === 'button' && n.props['aria-label'] === 'Review installed: Cinemeta');
    assert.ok(review);
    review.props.onClick();
    assert.deepEqual(calls, [installed.transportUrl]);
});

test('installed identity uses a normalized exact URL or reviewed ID, never an arbitrary URL prefix', () => {
    const option = picks.find(p => p.id === 'com.linvo.cinemeta');
    const alias = { transportUrl: 'https://v3-cinemeta.strem.io:443/manifest.json' };
    assert.equal(capabilities.findInstalledAddon(option, [alias]), alias);
    for (const addon of [{ transportUrl: option.transportUrl + '?private=FAKE' },
        { transportUrl: option.transportUrl, installed: false },
        { transportUrl: 'javascript:FAKE', manifest: { id: option.id } },
        { transportUrl: '', manifest: { id: option.id } }, null, {}]) {
        assert.equal(capabilities.findInstalledAddon(option, [addon]), null);
    }
    assert.equal(capabilities.findInstalledAddon({ setupUrl: 'https://fixture.invalid/' }, [{}]), null);
    assert.equal(capabilities.findInstalledAddon(option, undefined), null);
});

test('Sahilo suggestions preserve native personal sources and English shared-scope copy', () => {
    const installed = [{ transportUrl: picks[0].transportUrl, manifest: { id: picks[0].id } }];
    const personal = pageHarness(true, { installed, website: false, language: 'ar' });
    const nodes = personal.render();
    const section = nodes.find(n => n.type === FreeAddons);
    assert.equal(section.props.installedAddons, installed);
    assert.equal(section.props.serverAddons, false);
    assert.match(renderToStaticMarkup(FreeAddons(section.props)), /YouTube channels/);
    assert.equal(nodes.some(n => n.type === 'p' && n.props.className === 'server-scope'), false);
    const viewer = pageHarness(false, { language: 'ar' });
    const copy = viewer.render().find(n => n.type === 'p' && n.props.className === 'server-scope');
    assert.match(copy.props.children, /The owner manages server add-ons/);
    assert.doesNotMatch(copy.props.children, /[\u0600-\u06ff]/);
});
