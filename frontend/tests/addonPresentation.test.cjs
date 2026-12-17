const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const capabilities = require('../src/routes/Addons/addonCapabilities');
const filename = require.resolve('../src/routes/Addons/Addon/Addon');
const source = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const messages = { ADDON_CONFIGURE: 'Configure', ADDON_UNINSTALL: 'Uninstall', ADDON_INSTALL: 'Install', SHARE_ADDON: 'Share addon' };
function fixture(overrides = {}, language = 'en') {
    let expanded = false;
    const calls = [];
    const dataset = { addon: { transportUrl: 'https://fixture.invalid/manifest.json' } };
    const props = { id: 'fixture', name: 'Metadata fixture', resources: ['catalog', 'meta'], types: ['movie', 'series'],
        description: 'Short provider description', installed: true, serverAddons: true,
        behaviorHints: { configurable: true }, dataset,
        ...Object.fromEntries(['Install', 'Uninstall', 'Configure', 'Open', 'Share'].map((name) => ['on' + name, (event) => calls.push(event)])),
        ...overrides };
    const mocks = {
        react: { ...React, useState: () => [expanded, (value) => { expanded = typeof value === 'function' ? value(expanded) : value; }],
            useId: () => 'description-fixture', useCallback: (fn) => fn },
        'react-i18next': { useTranslation: () => ({ t: (key) => messages[key] || key, i18n: { language } }) },
        '@stremio/stremio-icons/react': { default: () => null },
        'stremio/components': { Image: () => null },
        '../addonCapabilities': capabilities,
        './styles': new Proxy({}, { get: (_, key) => key }),
    };
    const module = { exports: {} };
    vm.runInNewContext(source, { module, require: (name) => mocks[name] || require(name) }, { filename });
    function draw() {
        const tree = module.exports(props), elements = [];
        const visit = (node) => { if (React.isValidElement(node)) { elements.push(node); React.Children.forEach(node.props.children, visit); } };
        visit(tree);
        return { tree, elements, html: renderToStaticMarkup(tree), button: (label) => elements.find((node) => node.type === 'button' && node.props['aria-label'] === label) };
    }
    const click = (button) => {
        assert.ok(button, 'control is present');
        const event = { nativeEvent: { kind: 'fixture' }, stopPropagation() {} };
        button.props.onClick(event);
    };
    return { draw, calls, dataset, click };
}

test('capabilities use only explicit known declarations, including object resources', () => {
    assert.deepEqual(capabilities.addonCapabilities(['meta', { name: 'subtitles', types: ['series'] }, 'meta', 'unknown']), [
        { id: 'meta', label: 'Title information' }, { id: 'subtitles', label: 'Subtitles' },
    ]);
    for (const value of [null, undefined, {}, 'stream', [null, {}, 42, { name: '<script>' }]]) {
        assert.deepEqual(capabilities.addonCapabilities(value), []);
    }
    assert.deepEqual(capabilities.addonCapabilities(['catalog']).map((value) => value.id), ['catalog']);
});

test('capability search combines words and preserves Unicode without interpreting HTML', () => {
    const manifest = { name: 'Arabic Library', description: 'كتب عربية', resources: ['subtitles'], types: ['series'] };
    for (const query of ['  ', 'ARABIC subtitles', 'كتب', 'series']) assert.ok(capabilities.matchesAddonSearch(manifest, query));
    for (const query of ['stream', 'arabic catalogues', '<script>']) assert.equal(capabilities.matchesAddonSearch(manifest, query), false);
    assert.equal(capabilities.matchesAddonSearch(null, 'x'), false);
});

test('card controls are separate native keyboard buttons with readable names', () => {
    const f = fixture();
    const { tree, elements, html } = f.draw();
    assert.equal(tree.type, 'article');
    assert.equal(tree.props.onClick, undefined);
    const buttons = elements.filter((node) => node.type === 'button');
    assert.equal(buttons.length, 4);
    for (const button of buttons) {
        assert.equal(button.props.type, 'button');
        assert.notEqual(button.props.tabIndex, -1);
        assert.ok(button.props['aria-label']);
        assert.equal(button.props.onKeyDown, undefined, 'native keyboard activation is not duplicated');
    }
    assert.match(html, /Provider-declared capabilities/);
    assert.doesNotMatch(html, /Playback sources|Subtitles/);
});

test('expanding and collapsing long descriptions never opens, installs or shares', () => {
    const f = fixture({ description: 'Configuration details. '.repeat(30) });
    let rendered = f.draw();
    assert.match(rendered.html, /description-collapsed/);
    const more = rendered.button('More details: Metadata fixture');
    assert.equal(more.props.children, 'More details');
    assert.ok(more.props['aria-label'].startsWith(more.props.children), 'name starts with the visible label');
    assert.equal(more.props['aria-controls'], 'description-fixture');
    assert.equal(more.props['aria-expanded'], false);
    f.click(more);
    rendered = f.draw();
    assert.doesNotMatch(rendered.html, /description-collapsed/);
    const less = rendered.button('Show less: Metadata fixture');
    assert.equal(less.props.children, 'Show less');
    assert.ok(less.props['aria-label'].startsWith(less.props.children), 'name starts with the visible label');
    assert.equal(less.props['aria-expanded'], true);
    f.click(less);
    assert.match(f.draw().html, /description-collapsed/);
    assert.equal(f.calls.length, 0);
});

for (const [label, action] of [['Details for Metadata fixture', 'open'], ['Configure: Metadata fixture', 'configure'],
    ['Remove for everyone: Metadata fixture', 'uninstall'], ['Share addon: Metadata fixture', 'share']]) {
    test(`${action} dispatches exactly its existing callback with the original provider`, () => {
        const f = fixture();
        f.click(f.draw().button(label));
        assert.equal(f.calls.length, 1);
        assert.equal(f.calls[0].type, action);
        assert.equal(f.calls[0].dataset, f.dataset);
    });
}

test('read-only cards cannot mutate; configuration-required candidates configure before install', () => {
    const readOnly = fixture({ readOnly: true }).draw();
    assert.equal(readOnly.button('Configure: Metadata fixture'), undefined);
    assert.equal(readOnly.button('Remove for everyone: Metadata fixture'), undefined);
    assert.ok(readOnly.button('Share addon: Metadata fixture'));
    const f = fixture({ installed: false, behaviorHints: { configurationRequired: true } });
    f.click(f.draw().button('Configure: Metadata fixture'));
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].type, 'configure');
    const install = fixture({ installed: false, behaviorHints: undefined });
    install.click(install.draw().button('Install for everyone: Metadata fixture'));
    assert.equal(install.calls[0].type, 'install');
});

test('untrusted provider text is escaped and cannot create interactive markup', () => {
    const html = fixture({ name: '<script>bad</script>', description: '<img src=x onerror=bad()>', resources: ['<script>'] }).draw().html;
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /<script|<img/);
});


test('WatchHub is identified as external offers without claiming direct or free playback', () => {
    const manifest = { id: 'org.stremio.watchhub', name: 'WatchHub', resources: [{ name: 'stream' }] };
    assert.deepEqual(capabilities.addonCapabilities(manifest.resources, manifest.id), [{ id: 'stream', label: 'Where to watch' }]);
    assert.equal(capabilities.matchesAddonSearch(manifest, 'where to watch'), true);
    assert.equal(capabilities.matchesAddonSearch(manifest, 'playback sources'), false);
    const html = fixture({ ...manifest, description: '' }).draw().html;
    assert.match(html, /Where to watch/);
    assert.match(html, /External provider links/);
    assert.match(html, /rental, purchase or subscription/);
    assert.doesNotMatch(html, /Playback sources/);
    assert.deepEqual(capabilities.addonCapabilities(['stream'], 'other'), [{ id: 'stream', label: 'Playback sources' }]);
});

test('shared add-on controls stay English when media or subtitle language is Arabic', () => {
    const f = fixture({}, 'ar');
    assert.ok(f.draw().button('Remove for everyone: Metadata fixture'));
    assert.doesNotMatch(f.draw().html, /[\u0600-\u06ff]/);
});
