const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { getPublicAddonShareUrl } = require('../src/routes/Addons/addonSharePolicy');
const capabilities = require('../src/routes/Addons/addonCapabilities');
const filename = require.resolve('../src/routes/Addons/Addons');
const source = babel.transformSync(fs.readFileSync(process.env.ADDONS_SHARE_SOURCE || filename, 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
}).code;
const publicUrl = 'https://v3-cinemeta.strem.io/manifest.json';
const sensitiveUrls = [
    'https://fixture-user:FAKE-PASSWORD@private.invalid/manifest.json',
    'https://provider.invalid/manifest.json?api_token=FAKE-ONLY',
    'https://provider.invalid/torbox=FAKE-ONLY/manifest.json',
    'https://provider.invalid/eyJmYWtlIjoiY29uZmlnIn0/manifest.json',
    'https://FAKE-ACCOUNT.provider.invalid/manifest.json',
    'http://127.0.0.1:25600/manifest.json',
    publicUrl + '?language=en',
    publicUrl + '#FAKE-ONLY',
    'https://v3-cinemeta.strem.io.evil.invalid/manifest.json',
    'javascript:alert(1)', null, {},
];

function harness(url, website = true) {
    const states = [], shared = [], dispatched = [], external = [], details = [];
    let cursor = 0;
    const addon = { transportUrl: url, manifest: { id: 'fixture', name: 'Provider', version: '1.0.0',
        resources: ['stream'], types: ['series'], behaviorHints: { configurable: true } }, installed: true, flags: { official: true } };
    const Addon = () => null;
    const Container = ({ children }) => React.createElement('div', null, children);
    const SharePrompt = ({ url: value }) => { shared.push(value); return React.createElement('input', { readOnly: true, value }); };
    const mocks = {
        react: { ...React, useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial;
            return [states[i], next => { states[i] = next; }]; }, useRef: () => ({ current: null }),
        useMemo: fn => fn(), useCallback: fn => fn, useLayoutEffect: () => {} },
        'react-router': { useParams: () => ({}) },
        'react-router-dom': { useSearchParams: () => [new URLSearchParams()] },
        'react-i18next': { useTranslation: () => ({ t: key => key, i18n: { language: 'en' } }) },
        '@stremio/stremio-icons/react': { default: () => null },
        'stremio/common/sourceLabel': { sourceLabel: value => value },
        'stremio/core': { useCore: () => ({ transport: { dispatch: action => dispatched.push(action) } }) },
        'stremio/common': { usePlatform: () => ({ openExternal: value => external.push(value) }),
            useBinaryState: () => [false, () => {}, () => {}], withCoreSuspender: Component => Component },
        'stremio/components': { AddonDetailsModal: () => null, Button: () => null, Image: () => null,
            MainNavBars: Container, ModalDialog: Container, SearchBar: () => null, SharePrompt, TextInput: () => null, MultiselectMenu: () => null },
        'stremio/common/Toast/useToast': () => ({ show() {} }),
        './addonCapabilities': capabilities,
        './addonSharePolicy': { getPublicAddonShareUrl },
        'stremio/components/AddonDetailsModal/receivesWatchActivity': () => false,
        './FreeAddons': () => null,
        './Addon': Addon,
        './useInstalledAddons': () => ({ selected: {}, selectable: { types: ['series'] }, catalog: [addon] }),
        './useRemoteAddons': () => ({ selected: null }),
        './useAddonDetailsTransportUrl': () => [null, value => details.push(value)],
        './useSelectableInputs': () => [],
        './styles': new Proxy({}, { get: (_, key) => key }),
        './AddonPlaceholder': { AddonPlaceholder: () => null },
        'stremio/common/useWorkspaceAccess': { default: () => ({ atlas: true }) },
        'stremio/core/accountStorage': { isWebsiteAccount: () => website },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, { module, URL, require: name => mocks[name] || require(name) }, { filename });
    function draw() {
        cursor = 0;
        const tree = module.exports(), elements = [];
        function visit(node) { if (React.isValidElement(node)) { elements.push(node); React.Children.forEach(node.props.children, visit); } }
        visit(tree);
        return { elements, html: renderToStaticMarkup(tree) };
    }
    function action(name) {
        const card = draw().elements.find(node => node.type === Addon);
        card.props[name]({ dataset: card.props.dataset });
        return draw();
    }
    return { addon, draw, action, shared, dispatched, external, details };
}

test('public sharing is an exact reviewed URL allowlist, independent of provider flags', () => {
    assert.equal(getPublicAddonShareUrl(publicUrl), publicUrl);
    for (const value of sensitiveUrls) assert.equal(getPublicAddonShareUrl(value), null);
});

for (const website of [true, false]) {
    test(`actual Addons share action excludes configured/unknown links from all SharePrompt sinks (${website ? 'server' : 'personal'})`, () => {
        for (const value of sensitiveUrls.filter(value => typeof value === 'string')) {
            const h = harness(value, website);
            const result = h.action('onShare');
            assert.match(result.html, /Sharing is unavailable/);
            assert.match(result.html, /role="status"/);
            assert.equal(h.shared.length, 0, 'no SharePrompt mount, so no copy, social URLs or URL analytics');
            assert.ok(!result.html.includes(value));
            assert.doesNotMatch(result.html, /FAKE-|eyJmYWtl|facebook|twitter|reddit|<input/);
            assert.equal(h.dispatched.length, 0);
            assert.equal(h.external.length, 0);
        }
    });
}

test('reviewed public source still reaches the existing share control unchanged', () => {
    const h = harness(publicUrl);
    assert.match(h.action('onShare').html, /<input/);
    assert.deepEqual(h.shared, [publicUrl]);
});

test('sharing policy does not alter installation, configuration, details or stored transport', () => {
    const value = sensitiveUrls[2], h = harness(value);
    h.action('onShare');
    h.action('onInstall'); h.action('onConfigure'); h.action('onOpen');
    assert.equal(h.dispatched[0].args.args, h.addon);
    assert.equal(h.addon.transportUrl, value);
    assert.deepEqual(h.external, [value.replace('manifest.json', 'configure')]);
    assert.deepEqual(h.details, [value]);
});


test('each reviewed public source can be shared while every configured variant remains private', () => {
    const publicUrls = [
        publicUrl,
        'https://opensubtitles-v3.strem.io/manifest.json',
        'https://watchhub.strem.io/manifest.json',
        'https://anime-kitsu.strem.fun/manifest.json',
        'https://v3-channels.strem.io/manifest.json',
    ];
    for (const url of publicUrls) {
        assert.equal(getPublicAddonShareUrl(url), url);
        for (const value of [url + '?key=FAKE', url + '#FAKE', url.replace('/manifest.json', '/FAKE/manifest.json'),
            url.replace('https://', 'https://FAKE@'), url.replace('https:', 'http:')]) {
            assert.equal(getPublicAddonShareUrl(value), null);
            const h = harness(value);
            assert.match(h.action('onShare').html, /Sharing is unavailable/);
            assert.deepEqual(h.shared, []);
        }
    }
});
