// SPDX-License-Identifier: GPL-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { catalogRequestKey, discoverMatchesRoute, libraryMatchesRoute, normalizeLibrarySort, withLibraryTitle } = require('../src/common/browseRouteIdentity');
const request = { base: 'https://example.org/manifest.json', path: { type: 'series', id: 'top', extra: [['genre', 'Drama'], ['search', 'moon']] } };
const params = { transportUrl: request.base, type: 'series', catalogId: 'top' };
test('Discover restores only data belonging to the current catalogue and full query', () => {
    assert.equal(discoverMatchesRoute(request, params, new URLSearchParams('search=moon&genre=Drama')), true);
    assert.equal(discoverMatchesRoute(request, params, new URLSearchParams('search=sun&genre=Drama')), false);
    assert.equal(discoverMatchesRoute(request, { ...params, type: 'movie' }, new URLSearchParams('genre=Drama&search=moon')), false);
    assert.equal(discoverMatchesRoute(request, { ...params, transportUrl: 'https://another.org/manifest.json' }, new URLSearchParams('genre=Drama&search=moon')), false);
    assert.equal(discoverMatchesRoute(null, {}, new URLSearchParams()), false);
    assert.equal(discoverMatchesRoute(request, {}, new URLSearchParams()), true);
});
test('response identity, pagination and EPG date do not reset the same catalogue selection', () => {
    const paginated = { ...request, path: { ...request.path, extra: [['search', 'moon'], ['genre', 'Drama'], ['skip', '36'], ['epg_date', '2026-12-03']] } };
    assert.equal(catalogRequestKey(request), catalogRequestKey(paginated));
});
test('Library waits for the requested type and sort, without treating title filtering as a provider request', () => {
    assert.equal(libraryMatchesRoute({ type: 'series', sort: 'name' }, 'series', new URLSearchParams('sort=name&title=سماء')), true);
    assert.equal(libraryMatchesRoute({ type: 'movie', sort: 'name' }, 'series', new URLSearchParams('sort=name')), false);
    assert.equal(libraryMatchesRoute({ type: 'series', sort: 'lastwatched' }, 'series', new URLSearchParams('sort=name')), false);
    assert.equal(libraryMatchesRoute(null, undefined, new URLSearchParams()), false);
});
test('sort/type links retain local Unicode title search and preserve existing parameters', () => {
    const path = withLibraryTitle('/library/series?sort=name', 'الأمير & Moon');
    const [route, query] = path.split('?');
    assert.equal(route, '/library/series');
    assert.equal(new URLSearchParams(query).get('title'), 'الأمير & Moon');
    assert.equal(new URLSearchParams(query).get('sort'), 'name');
    assert.equal(withLibraryTitle(path, ''), '/library/series?sort=name');
    assert.equal(new URLSearchParams(withLibraryTitle('/library', 'x'.repeat(200)).split('?')[1]).get('title').length, 100);
});
test('typing a local Library filter keeps the actual core Load action stable', () => {
    let memo, lastAction;
    const module = { exports: {} }, urlParams = { type: 'series' };
    const react = {
        useCallback: value => value,
        useMemo: (fn, deps) => {
            if (!memo || deps.some((value, index) => value !== memo.deps[index])) memo = { deps, value: fn() };
            return memo.value;
        },
    };
    const filename = require.resolve('../src/routes/Library/useLibrary');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require(name) {
        if (name === 'react') return react;
        if (name === 'stremio/core') return { useCore: () => ({ transport: { dispatch() {} } }) };
        if (name === 'stremio/common/browseRouteIdentity') return require('../src/common/browseRouteIdentity');
        if (name === 'stremio/common') return { useModelState: ({ action }) => { lastAction = action; return {}; } };
        throw Error(name);
    } });
    module.exports('library', urlParams, new URLSearchParams('sort=name'));
    const before = lastAction;
    module.exports('library', urlParams, new URLSearchParams('sort=name&title=Moon'));
    assert.equal(lastAction, before, 'typing must not unload/reload the core list');
    module.exports('library', urlParams, new URLSearchParams('sort=lastwatched&title=Moon'));
    assert.notEqual(lastAction, before, 'a genuine sort change loads the requested list');
    const defaultAction = lastAction;
    module.exports('library', urlParams, new URLSearchParams('sort=not-a-sort&title=Moon'));
    assert.equal(lastAction, defaultAction, 'malformed URLs use the valid default action');
    assert.equal(lastAction.args.args.request.sort, 'lastwatched');
});

test('invalid Library sort links normalize before the core request and route matching', () => {
    for (const sort of ['lastwatched', 'name', 'namereverse', 'timeswatched', 'watched', 'notwatched']) {
        assert.equal(normalizeLibrarySort(sort), sort);
    }
    for (const sort of [null, undefined, '', 'lastWatched', 'invalid', '__proto__']) {
        assert.equal(normalizeLibrarySort(sort), 'lastwatched');
        const query = new URLSearchParams();
        if (sort !== null && sort !== undefined) query.set('sort', sort);
        assert.equal(libraryMatchesRoute({ type: null, sort: 'name' }, undefined, query), false);
        assert.equal(libraryMatchesRoute({ type: null, sort: 'lastwatched' }, undefined, query), true);
    }
});
