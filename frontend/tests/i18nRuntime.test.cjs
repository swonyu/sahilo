const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const i18next = require('i18next');
const binding = require('react-i18next');

// Execute the production bootstrap with real i18next and React bindings. Only
// unrelated browser/app mounting is stubbed. The actual interface policy reads installed JSON;
// there are no accounts, network requests or copied production configuration.
async function bootstrap() {
    const instance = i18next.createInstance();
    const previous = binding.getI18n();
    let initialized;
    const init = instance.init.bind(instance);
    instance.init = (...args) => (initialized = init(...args));
    const empty = () => null;
    const document = { documentElement: { lang: 'ar', dir: 'rtl' }, getElementById: () => ({}) };
    const filename = path.resolve(__dirname, '../src/index.js');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: 'index.jsx',
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    }).outputText;
    const stubs = {
        react: React, 'react-dom/client': { createRoot: () => ({ render() {} }) },
        'react-router-dom': { HashRouter: empty },
        i18next: instance, 'react-i18next': binding,
        bowser: { parse: () => ({}) }, './App': empty,
        './App/WebUpdateScreen': { default: empty }, './core': { CoreProvider: empty },
        './common': { FileDropProvider: empty, PlatformProvider: empty },
        './common/interfaceLanguage': require('../src/common/interfaceLanguage'),
        './common/Platform/device': { name: 'synthetic' },
    };
    vm.runInNewContext(code, {
        process: { env: {} }, window: { navigator: { userAgent: 'synthetic-fixture' } },
        document,
        require(name) {
            if (Object.hasOwn(stubs, name)) return stubs[name];
            throw new Error(`Unexpected bootstrap dependency: ${name}`);
        },
    }, { filename });
    assert.ok(initialized, 'Production bootstrap must call init');
    await initialized;
    return { instance, document, cleanup() { instance.off(); binding.setI18n(previous); } };
}

test('pins a declaration-compatible i18next pair without selector API adoption', () => {
    const manifest = require('../package.json');
    assert.equal(manifest.dependencies.i18next, '24.2.3');
    assert.equal(manifest.dependencies['react-i18next'], '15.6.1');
    assert.equal(require('i18next/package.json').version, manifest.dependencies.i18next);
    assert.equal(require('react-i18next/package.json').version, manifest.dependencies['react-i18next']);
});

test('production bootstrap uses English resources and replaces legacy document language and direction', async (t) => {
    const h = await bootstrap(); t.after(h.cleanup);
    const { instance: i18n } = h;
    assert.equal(i18n.isInitialized, true);
    assert.equal(i18n.language, 'en-US');
    assert.equal(i18n.resolvedLanguage, 'en-US');
    assert.equal(i18n.dir(), 'ltr');
    assert.deepEqual(h.document.documentElement, { lang: 'en', dir: 'ltr' });
    assert.equal(i18n.t('quality', { ns: 'streamioSources' }), 'Quality');
    assert.equal(i18n.t('showMore', { ns: 'streamioSources', count: 3 }), 'More sources (3)');
    assert.equal(i18n.hasResourceBundle('ar-AR', 'translation'), false);
    assert.equal(i18n.hasResourceBundle('ar-AR', 'streamioSources'), false);
    assert.equal(i18n.services.backendConnector.backend, null, 'English-only bootstrap must not install a lazy locale backend');
});

test('legacy Arabic and unsupported language requests resolve to English without loading another locale', async (t) => {
    const h = await bootstrap(); t.after(h.cleanup);
    const { instance: i18n } = h;
    const english = require('stremio-translations/en-US.json');
    const key = Object.keys(english).find(key => typeof english[key] === 'string' && !english[key].includes('{{'));
    assert.ok(key);
    for (const language of ['ar-AR', 'zz-ZZ', 'en-US']) {
        await i18n.changeLanguage(language);
        assert.equal(i18n.resolvedLanguage, 'en-US');
        assert.equal(i18n.t(key), english[key]);
        assert.equal(i18n.t('quality', { ns: 'streamioSources' }), 'Quality');
        assert.equal(i18n.t('gateMissing', { defaultValue: 'Safe default' }), 'Safe default');
        assert.equal(i18n.hasResourceBundle('ar-AR', 'translation'), false);
        assert.equal(i18n.hasResourceBundle('zz-ZZ', 'translation'), false);
        assert.deepEqual(h.document.documentElement, { lang: 'en', dir: 'ltr' });
    }
});

test('real translator preserves English plurals and literal interpolation after legacy language requests', async (t) => {
    const h = await bootstrap(); t.after(h.cleanup);
    const { instance: i18n } = h;
    i18n.addResourceBundle('en-US', 'gateFixture', {
        items_one: '{{count}} item', items_other: '{{count}} items', hello: 'Hello {{name}}',
    });
    for (const language of ['en-US', 'ar-AR', 'zz-ZZ']) {
        await i18n.changeLanguage(language);
        for (const [count, expected] of [[0, '0 items'], [1, '1 item'], [2, '2 items'], [3, '3 items'], [11, '11 items'], [100, '100 items']]) {
            assert.equal(i18n.t('items', { ns: 'gateFixture', count }), expected);
        }
        assert.equal(i18n.t('hello', { ns: 'gateFixture', name: '<b>A&B</b>' }), 'Hello <b>A&B</b>');
    }
});

test('actual useTranslation retains English rendering after legacy and unsupported language requests', async (t) => {
    const h = await bootstrap(); t.after(h.cleanup);
    function Label() {
        const { t, ready } = binding.useTranslation('streamioSources');
        assert.equal(ready, true);
        return React.createElement('span', { dir: h.document.documentElement.dir }, t('showMore', { count: 2 }));
    }
    const render = () => renderToStaticMarkup(React.createElement(binding.I18nextProvider,
        { i18n: h.instance }, React.createElement(Label)));
    for (const language of ['en-US', 'ar-AR', 'zz-ZZ', 'en-US']) {
        await h.instance.changeLanguage(language);
        assert.equal(render(), '<span dir="ltr">More sources (2)</span>');
    }
});
