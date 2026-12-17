const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadHook(name, location) {
    const navigations = [];
    const file = path.join(__dirname, '../src/routes/Details', name + '.ts');
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const dependencies = {
        react: { useMemo: fn => fn(), useCallback: fn => fn },
        'react-router': { useLocation: () => location, useNavigate: () => (...args) => navigations.push(args),
            useSearchParams: () => [new URLSearchParams(location.search)] },
        'stremio-router': { toPath: href => href.startsWith('#') ? href.slice(1) : href },
        'stremio/common/episodeAutoplay': require('../src/common/episodeAutoplay'),
    };
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, require: name => {
        if (name === 'react-router-dom') return dependencies['react-router'];
        assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name];
    } });
    return { value: module.exports.default(), navigations };
}

test('Other episodes query selection survives navigation without losing origin or unrelated query values', () => {
    const location = { pathname: '/detail/anime/show/', search: '?season=other&sort=name', state: { from: 'Library' } };
    const h = loadHook('useSeason', location);
    assert.equal(h.value[0], 'other');
    h.value[1](0);
    assert.equal(h.navigations[0][0], '/detail/anime/show?season=0&sort=name');
    assert.equal(h.navigations[0][1].replace, true);
    assert.equal(h.navigations[0][1].state, location.state);
    h.value[1]('other');
    assert.equal(h.navigations[1][0], '/detail/anime/show?season=other&sort=name');
});

test('returning directly from unnumbered sources opens its exact Other episodes group', () => {
    for (const season of [undefined, 0, 2]) {
        const video = { id: 'show:extra', season, deepLinks: { metaDetailsVideos: '#/detail/anime/show' } };
        const location = { pathname: '/detail/anime/show/show%3Aextra', search: '', state: { from: 'Library' } };
        const h = loadHook('useEpisodeNavigation', location);
        h.value.openVideos(video);
        assert.equal(h.navigations[0][0], '/detail/anime/show?season=' + (season === undefined ? 'other' : season));
        assert.equal(h.navigations[0][1].replace, true);
        assert.equal(h.navigations[0][1].state.from, 'Library');
        assert.equal(h.navigations[0][1].state.streamioEpisodeAutoplay, undefined);
    }
});
