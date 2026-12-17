const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sourceLabel } = require('../src/common/sourceLabel');

// Execute the actual hook and catalog translation helper without a browser/core.
// Navigation is captured at the router boundary; toPath itself has separate tests.
function load(relative, imports) {
    const filename = path.join(__dirname, '../src', relative);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module,
        exports: module.exports,
        require(name) {
            if (Object.hasOwn(imports, name)) return imports[name];
            throw Error(`Unexpected dependency: ${name}`);
        },
    }, { filename, timeout: 1000 });
    return module.exports;
}

function harness(translations = {}) {
    const navigations = [], routeTargets = [];
    const react = { useMemo: callback => callback(), useCallback: callback => callback };
    const useTranslate = load('common/useTranslate.js', {
        react,
        './sourceLabel': { sourceLabel },
        'react-i18next': { useTranslation: () => ({
            t: (key, options) => translations[key] ?? options?.defaultValue ?? key,
        }) },
    });
    const useSelectableInputs = load('routes/Discover/useSelectableInputs.js', {
        react,
        'stremio/common/sourceLabel': { sourceLabel },
        'react-router': { useNavigate: () => value => navigations.push(value) },
        'stremio/common': { useTranslate },
        'stremio-router/toPath': { default: href => { routeTargets.push(href); return `route:${href}`; } },
    });
    return { render: useSelectableInputs, navigations, routeTargets };
}

function catalog({ provider = 'first', id = 'top', type = 'movie', name = 'Popular movies', selected = false } = {}) {
    const base = `https://${provider}.example/manifest.json`;
    return {
        id, type, name, selected,
        addon: { transportUrl: base, manifest: { id: `example.${provider}`, name: `${provider} add-on` } },
        deepLinks: { discover: `#/discover/${encodeURIComponent(base)}/${type}/${id}` },
    };
}

function discover(catalogs, selected = catalogs.find(option => option.selected), extra = []) {
    return {
        selected: selected ? { request: {
            base: selected.addon.transportUrl,
            path: { resource: 'catalog', type: selected.type, id: selected.id, extra: [] },
        } } : null,
        selectable: {
            catalogs,
            types: selected ? [{ type: selected.type, selected: true, deepLinks: selected.deepLinks }] : [],
            extra,
            nextPage: false,
        },
    };
}

test('catalog title follows the selected add-on when catalog IDs are shared', () => {
    const first = catalog();
    const second = catalog({ provider: 'second', name: 'New releases', selected: true });
    const [[, input]] = harness().render(discover([first, second]));
    assert.equal(input.value, second.deepLinks.discover);
    assert.equal(input.options.find(option => option.value === input.value).label, 'New releases');
    assert.equal(input.title(), 'New releases');
});

test('catalog title follows the selected type when the same add-on reuses an ID', () => {
    const movie = catalog({ name: 'Movie favorites' });
    const series = catalog({ type: 'series', name: 'Series favorites', selected: true });
    const [[typeInput, catalogInput]] = harness().render(discover([movie, series]));
    assert.equal(typeInput.title(), 'Series');
    assert.equal(catalogInput.value, series.deepLinks.discover);
    assert.equal(catalogInput.title(), 'Series favorites');
});

test('selected catalog keeps its provider-specific translated name', () => {
    const first = catalog();
    const second = catalog({ provider: 'second', name: 'Provider default', selected: true });
    const h = harness({ CATALOG_example_first_top: 'First translated catalog', CATALOG_example_second_top: 'Second translated catalog' });
    const [[, input]] = h.render(discover([first, second]));
    assert.equal(input.title(), 'Second translated catalog');
});

test('a custom catalog name is retained when it has no translation', () => {
    const selected = catalog({ id: 'weekend-picks', name: 'Weekend picks • Sci-fi', selected: true });
    const [[, input]] = harness().render(discover([selected]));
    assert.equal(input.title(), selected.name);
    assert.equal(input.options[0].label, selected.name);
});

test('a selected request outside the available catalogs retains its ID fallback', () => {
    const unavailable = catalog({ provider: 'uninstalled', id: 'custom-list' });
    const [[, input]] = harness().render(discover([], unavailable));
    assert.equal(input.title(), 'custom-list');
    assert.equal(input.value, undefined);
});

test('an empty selection retains the select-catalog prompt', () => {
    const [[, input]] = harness().render(discover([]));
    assert.equal(input.title, 'SELECT_CATALOG');
    assert.equal(input.value, undefined);
});

test('type, catalog and genre changes keep their original deep links and router boundary', () => {
    const selected = catalog({ provider: 'second', name: 'New releases', selected: true });
    const genreHref = `${selected.deepLinks.discover}?genre=Science%20Fiction`;
    const h = harness();
    const [inputs, nextPage] = h.render(discover([catalog(), selected], selected, [{
        name: 'genre', isRequired: false,
        options: [{ value: 'Science Fiction', selected: true, deepLinks: { discover: genreHref } }],
    }]));
    for (const input of inputs) input.onSelect(input.value);
    assert.deepEqual(h.routeTargets, [selected.deepLinks.discover, selected.deepLinks.discover, genreHref]);
    assert.deepEqual(h.navigations, h.routeTargets.map(href => `route:${href}`));
    assert.equal(inputs[2].title, 'Science Fiction');
    assert.equal(inputs[2].active, true);
    assert.equal(nextPage, false);
});
