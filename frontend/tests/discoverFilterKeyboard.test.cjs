// Streamio filter keyboard regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '../src');
const defaults = [
    { value: 'catalog:first?genre=Drama', label: 'Drama', description: 'First catalogue' },
    { value: 'catalog:second?genre=%D8%A3%D9%86%D9%85%D9%8A', label: 'أنمي', description: 'Anime source' },
    { value: 'catalog:all', label: 'None', default: true },
];

function fixture({ query = '', selected = defaults[0].value, options = defaults, copies = 1 } = {}) {
    const inputs = [];
    const selectedValues = [];
    const react = { ...React, createElement(type, props, ...children) {
        if (type === 'input') inputs.push(props);
        return React.createElement(type, props, ...children);
    } };
    const load = relative => {
        const filename = path.join(root, relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React, esModuleInterop: true },
        }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports, require(name) {
            if (name === 'react') return react;
            if (name === 'react-i18next') return { useTranslation: () => ({ t: key => ({ ALL: 'All', SEARCH_NO_RESULTS: 'No results' }[key] ?? key) }) };
            if (name === 'classnames') return require('classnames');
            if (name === 'stremio/components/RadioButton') return load('components/RadioButton/RadioButton.tsx');
            if (name.endsWith('.less')) return new Proxy({}, { get: (_, key) => key });
            throw Error('Unexpected filter fixture dependency: ' + name);
        } }, { filename });
        return module.exports.default;
    };
    const Choices = load('routes/Discover/FiltersSheet/Selection/Choices/Choices.tsx');
    const filter = { id: 'catalog', label: 'Catalogue', value: selected, options };
    const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
        ...Array.from({ length: copies }, (_, index) => React.createElement(Choices, {
            key: index, filter, query, onSelect: value => selectedValues.push(value),
        }))));
    return { inputs, selectedValues, html };
}

test('filter choices expose one native named radio group instead of hidden independent controls', () => {
    const h = fixture();
    assert.equal(h.inputs.length, 3);
    assert.ok(h.inputs.every(input => input.type === 'radio'));
    assert.ok(h.inputs.every(input => typeof input.name === 'string' && input.name.length > 0));
    assert.equal(new Set(h.inputs.map(input => input.name)).size, 1);
    assert.ok(h.inputs.every(input => input.tabIndex !== -1 && input['aria-hidden'] !== true));
    assert.match(h.html, /role="radiogroup" aria-label="Catalogue"/);
    assert.doesNotMatch(h.html, /role="radio"/);
});

test('native values and checked state preserve exact catalogue and Unicode identities', () => {
    const h = fixture({ selected: defaults[1].value });
    assert.deepEqual(h.inputs.map(input => input.value), defaults.map(option => option.value));
    assert.deepEqual(h.inputs.map(input => input.checked), [false, true, false]);
    assert.equal(h.inputs[1]['aria-label'], 'أنمي Anime source');
    assert.match(h.html, /أنمي/);
});

test('native change selects the exact option once and ignores an unchecked event', () => {
    const h = fixture();
    const option = h.inputs[1];
    option.onChange({ target: { checked: false }, currentTarget: { checked: false } });
    assert.deepEqual(h.selectedValues, []);
    option.onChange({ target: { checked: true }, currentTarget: { checked: true } });
    assert.deepEqual(h.selectedValues, [defaults[1].value]);
    assert.equal(option.onClick, undefined, 'An unchecked choice must not also select in its click handler');
});

test('clicking an already selected option still returns through the existing selection callback once', () => {
    const h = fixture();
    h.inputs[0].onClick();
    assert.deepEqual(h.selectedValues, [defaults[0].value]);
});

test('Enter retains explicit selection and Space or arrows remain native radio actions', () => {
    const h = fixture();
    const option = h.inputs[1];
    assert.equal(typeof option.onKeyDown, 'function');
    let prevented = 0;
    const stopped = [];
    for (const key of [' ', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Tab']) {
        option.onKeyDown({ key, preventDefault() { prevented++; }, stopPropagation() { stopped.push(key); } });
    }
    assert.deepEqual(stopped, ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'], 'Only radio arrow keys bypass the page-wide spatial navigator');
    assert.equal(prevented, 0);
    assert.deepEqual(h.selectedValues, []);
    option.onKeyDown({ key: 'Enter', preventDefault() { prevented++; } });
    assert.equal(prevented, 1);
    assert.deepEqual(h.selectedValues, [defaults[1].value]);
});

test('concurrent filter sheets use separate native groups', () => {
    const h = fixture({ copies: 2 });
    assert.equal(h.inputs.length, 6);
    assert.ok(h.inputs[0].name && h.inputs[3].name);
    assert.equal(h.inputs[0].name, h.inputs[1].name);
    assert.equal(h.inputs[3].name, h.inputs[4].name);
    assert.notEqual(h.inputs[0].name, h.inputs[3].name);
});

test('search matches translated defaults, labels and descriptions without adding hidden choices', () => {
    for (const [query, expected] of [[' all ', 2], ['ANIME SOURCE', 1], ['أنمي', 1], ['Drama', 0]]) {
        const h = fixture({ query });
        assert.equal(h.inputs.length, 1);
        assert.equal(h.inputs[0]['aria-label'], [expected === 2 ? 'All' : defaults[expected].label, defaults[expected].description].filter(Boolean).join(' '));
    }
});

test('unmatched filters expose an empty status and no selectable controls', () => {
    const h = fixture({ query: 'No matching option' });
    assert.equal(h.inputs.length, 0);
    assert.match(h.html, /role="status">No results/);
});
