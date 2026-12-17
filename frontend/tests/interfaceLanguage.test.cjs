const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const babel = require('@babel/core');
const ts = require('typescript');
const { createInstance } = require('i18next');
const { INTERFACE_LANGUAGE, interfaceI18nOptions, applyInterfaceDocument, syncInterfaceLanguage } = require('../src/common/interfaceLanguage');

test('only English UI resources initialize and stale locale signals return to English', async () => {
    const i18n = createInstance();
    await i18n.init(interfaceI18nOptions);
    assert.deepEqual(Object.keys(i18n.options.resources), ['en-US']);
    for (const stored of ['ar-AR', 'ar-SA', 'ara', 'fr-FR', undefined]) {
        await i18n.changeLanguage(stored);
        await syncInterfaceLanguage(i18n);
        assert.equal(i18n.language, INTERFACE_LANGUAGE);
        assert.equal(i18n.t('SETTINGS'), 'Settings');
        assert.equal(require('../src/translations/sourceLanguage').sourceLanguage(stored), 'en-US');
    }
    const document = { documentElement: { lang: 'ar', dir: 'rtl' } };
    applyInterfaceDocument(document);
    assert.deepEqual(document.documentElement, { lang: 'en', dir: 'ltr' });
});

test('interface settings render without a language selector and retain zoom and other controls', () => {
    const filename = path.resolve(__dirname, '../src/routes/Settings/Interface/Interface.tsx');
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
    const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), forwardRef: (component) => component };
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, require(name) {
        if (name === 'react') return { ...react, default: react };
        if (name === 'stremio/common') return { usePlatform: () => ({ shell: { active: true } }) };
        if (name === 'stremio/components') return { Scale: 'Scale', Toggle: 'Toggle' };
        if (name === '../components') return { Group: 'Group', Row: 'Row' };
        if (name === 'react-i18next') return { useTranslation: () => ({ t: key => key }) };
        if (name === './useInterfaceOptions') return { default: () => ({ interfaceSize: { value: 100 } }) };
        throw new Error(name);
    } });
    const tree = module.exports.default({ profile: { settings: { interfaceLanguage: 'ar-AR', subtitlesLanguage: 'ara' } } }, null);
    const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(node.children)] : [];
    const labels = nodes(tree).map(node => node.props.label);
    assert.equal(labels.includes('SETTINGS_UI_LANGUAGE'), false);
    assert.equal(labels.includes('SETTINGS_UI_ZOOM'), true);
    assert.equal(labels.includes('SETTINGS_BLUR_UNWATCHED_IMAGE'), true);
    assert.deepEqual(require('../src/common/interfaceLanguages.json').map(({ codes }) => codes[0]), ['en-US']);
});

test('saved Arabic subtitle preference and account data survive profile mapping', () => {
    const filename = path.resolve(__dirname, '../src/common/useProfile.js');
    const profile = { auth: { userId: 'synthetic' }, settings: { interfaceLanguage: 'ar-AR', subtitlesLanguage: 'ara', audioLanguage: 'jpn', hideSpoilers: true } };
    const before = JSON.stringify(profile);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: () => ({ map }) => map({ profile }) });
    const mapped = module.exports();
    assert.equal(mapped.settings.subtitlesLanguage, 'ara');
    assert.equal(mapped.settings.audioLanguage, 'jpn');
    assert.equal(mapped.auth, profile.auth);
    assert.equal(JSON.stringify(profile), before);
});

test('calendar headings use English even when the saved interface preference is Arabic', () => {
    const filename = path.resolve(__dirname, '../src/routes/Calendar/useCalendarDate.ts');
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, require(name) {
        if (name === 'react') return { useCallback: (fn) => fn };
        return { INTERFACE_LANGUAGE };
    } });
    const dates = module.exports.default({ settings: { interfaceLanguage: 'ar-AR' } });
    assert.equal(dates.toMonthYear({ year: 2026, month: 11 }), 'November 2026');
    assert.match(dates.toDayMonth({ year: 2026, month: 11, day: 10 }), /November/);
});

test('boot and profile updates use the fixed UI policy without changing media preferences', () => {
    const index = fs.readFileSync(path.resolve(__dirname, '../src/index.js'), 'utf8');
    const app = fs.readFileSync(path.resolve(__dirname, '../src/App/App.js'), 'utf8');
    assert.match(index, /init\(interfaceI18nOptions\)/);
    assert.doesNotMatch(index, /import\(|streamioSources\.ar/);
    assert.match(app, /syncInterfaceLanguage\(i18n\)/);
    assert.doesNotMatch(app, /changeLanguage\(profile\.settings/);
    babel.parseSync(app, { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] });
});

test('Arabic browser still promotes Arabic subtitles without enabling an Arabic interface', () => {
    const modules = {};
    function load(relative) {
        if (modules[relative]) return modules[relative];
        const filename = path.resolve(__dirname, '../src/common/' + relative + '.ts');
        const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(compiled, { module, exports: module.exports, navigator: { language: 'ar-SA' }, require(name) {
            if (name === 'react') return { useMemo: (fn) => fn() };
            if (name === 'stremio/common/languages') return load('languages');
            return require(name);
        } });
        return modules[relative] = module.exports;
    }
    const options = [{ value: 'eng', label: 'English' }, { value: 'ara', label: 'العربية' }, { value: 'jpn', label: 'Japanese' }];
    const result = load('useLanguageSorting').default(options);
    assert.equal(result.sortedOptions[0].value, 'ara');
    assert.equal(result.sortedOptions.length, 3);
    assert.equal(options[0].value, 'eng');
});
