const test = require('node:test');
const assert = require('node:assert/strict');
const { createSearchResultsHarness } = require('./helpers/searchResultsHarness.cjs');

const isEmpty = catalog => catalog.content?.type === 'Err' && catalog.content.content === 'EmptyContent';
const isSettled = state => state.catalogs.length > 0 && state.catalogs.every(catalog => ['Ready', 'Err'].includes(catalog.content?.type));
async function harness(t) {
    const h = await createSearchResultsHarness();
    t.after(h.dispose);
    return h;
}
async function complete(h, mode) {
    h.setResponse(mode);
    h.beginQuery();
    h.loadRange({ start: 0, end: h.state().catalogs.length - 1 });
    await h.waitFor(isSettled);
    return h.render();
}

test('blank Search query shows guidance without an empty-results announcement', async t => {
    const h = await harness(t);
    assert.equal(h.state().selected, null);
    const html = h.render();
    assert.ok(html.includes(h.strings.SEARCH_ANYTHING));
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('unloaded search catalogs retain placeholders until the real LoadRange callback runs', async t => {
    const h = await harness(t);
    const html = h.beginQuery(new URLSearchParams({ search: 'fixture-query' }));
    assert.deepEqual(h.action(), { action: 'Load', args: { model: 'CatalogsWithExtra', args: { extra: [['search', 'fixture-query']] } } });
    assert.ok(h.state().catalogs.length > 0);
    assert.ok(h.state().catalogs.every(catalog => catalog.content === null));
    assert.match(html, /data-loading-row/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
    assert.equal(h.requests.some(request => request.catalog), false);
});

test('actual search callback loads Ready results and supports the legacy query parameter', async t => {
    const h = await harness(t);
    h.setResponse('ready');
    h.beginQuery(new URLSearchParams({ query: 'fixture-legacy-query' }));
    h.loadRange({ start: 0, end: h.state().catalogs.length - 1 });
    await h.waitFor(isSettled);
    assert.deepEqual(h.state().selected.extra, [['search', 'fixture-legacy-query']]);
    assert.ok(h.state().catalogs.every(catalog => catalog.content.type === 'Ready'));
    const html = h.render();
    assert.match(html, /Synthetic matching title/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
    assert.ok(h.requests.some(request => request.catalog));
    assert.ok(h.requests.every(request => request.intercepted));
});

test('real core transport failures keep their error rows rather than a no-results status', async t => {
    const h = await harness(t);
    const html = await complete(h, 'error');
    assert.ok(h.state().catalogs.every(catalog => catalog.content.type === 'Err' && !isEmpty(catalog)));
    assert.match(html, /data-result-row/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('empty catalogs mixed with a real failure preserve the failure row', async t => {
    const h = await harness(t);
    const html = await complete(h, 'mixed-error');
    assert.ok(h.state().catalogs.some(isEmpty));
    assert.ok(h.state().catalogs.some(catalog => catalog.content.type === 'Err' && !isEmpty(catalog)));
    assert.match(html, /data-result-row/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('empty catalogs mixed with matches preserve the matching results', async t => {
    const h = await harness(t);
    const html = await complete(h, 'mixed-ready');
    assert.ok(h.state().catalogs.some(isEmpty));
    assert.ok(h.state().catalogs.some(catalog => catalog.content.type === 'Ready'));
    assert.match(html, /Synthetic matching title/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('empty catalogs do not finish a search while offscreen catalogs remain unloaded', async t => {
    const h = await harness(t);
    h.beginQuery();
    h.loadRange({ start: 0, end: 0 });
    await h.waitFor(state => isEmpty(state.catalogs[0]));
    assert.ok(h.state().catalogs.slice(1).some(catalog => catalog.content === null));
    const html = h.render();
    assert.match(html, /data-loading-row/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('empty catalogs do not finish a search while another catalog is still loading', async t => {
    const h = await harness(t);
    h.beginQuery();
    h.loadRange({ start: 0, end: 0 });
    await h.waitFor(state => isEmpty(state.catalogs[0]));
    h.setResponse('hold');
    h.loadRange({ start: 1, end: 1 });
    await h.waitFor(state => state.catalogs[1].content?.type === 'Loading');
    const html = h.render();
    assert.match(html, /data-loading-row/);
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
    h.releaseResponses();
    await h.waitFor(state => isEmpty(state.catalogs[1]));
});

test('no compatible search catalogs retain the existing no-addons message', async t => {
    const h = await harness(t);
    // The real model's unsupported type gives an authentic zero-catalog state;
    // Search itself has no type filter. This isolates its existing UI branch.
    const html = h.noCompatibleCatalog();
    assert.equal(h.state().catalogs.length, 0);
    assert.ok(html.includes(h.strings.STREMIO_TV_SEARCH_NO_ADDONS));
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('clearing a completed search dispatches Unload and restores query guidance', async t => {
    const h = await harness(t);
    await complete(h, 'empty');
    const html = h.beginQuery(new URLSearchParams());
    assert.deepEqual(h.action(), { action: 'Unload' });
    assert.equal(h.state().selected, null);
    assert.ok(html.includes(h.strings.SEARCH_ANYTHING));
    assert.ok(!html.includes(h.strings.SEARCH_NO_RESULTS));
});

test('successful no-match responses show one polite no-results status with a decorative image', async t => {
    const h = await harness(t);
    const html = await complete(h, 'empty');
    assert.ok(h.state().catalogs.length > 0);
    assert.ok(h.state().catalogs.every(isEmpty), 'the installed WASM must produce actual EmptyContent state');
    assert.ok(html.includes(h.strings.SEARCH_NO_RESULTS), 'a completed search with no matches must show a visible no-results status');
    assert.equal((html.match(/role="status"/g) || []).length, 1);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /<img[^>]*alt=""/);
    assert.match(html, /<img[^>]*aria-hidden="true"/);
    assert.doesNotMatch(html, /data-loading-row|data-result-row/);
    assert.ok(!html.includes(h.strings.STREMIO_TV_SEARCH_NO_ADDONS));
});
