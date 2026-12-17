const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness() {
    const calls = [];
    const selections = [];
    const slots = [];
    let cursor = 0;
    let core = { transport: { dispatch: (...args) => calls.push(args) } };
    const react = {
        useMemo(fn, deps) {
            const index = cursor++;
            const previous = slots[index];
            if (!previous || previous.deps.length !== deps.length
                || deps.some((value, offset) => !Object.is(value, previous.deps[offset]))) {
                slots[index] = { deps, value: fn() };
            }
            return slots[index].value;
        },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    };
    const module = { exports: {} };
    const filename = path.resolve(__dirname, '../src/routes/Library/useLibrary.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module,
        exports: module.exports,
        require(name) {
            if (name === 'react') return react;
            if (name === 'stremio/core') return { useCore: () => core };
            if (name === 'stremio/common/browseRouteIdentity') return require('../src/common/browseRouteIdentity');
            if (name === 'stremio/common') return { useModelState(args) {
                selections.push(args);
                return { selected: args.action.args.args.request, catalog: [], selectable: { nextPage: true } };
            } };
            throw new Error(`Unexpected dependency: ${name}`);
        },
    }, { filename });
    return {
        calls,
        selections,
        render(model, nextCore) {
            if (nextCore) core = nextCore;
            cursor = 0;
            return module.exports(model, { type: 'series' }, new URLSearchParams('sort=lastwatched'));
        },
    };
}

for (const model of ['library', 'continue_watching']) {
    test(`${model} pagination targets the list being loaded`, () => {
        const h = harness();
        const [state, loadNextPage] = h.render(model);
        assert.equal(h.selections[0].model, model);
        assert.equal(state.selected.type, 'series');
        assert.equal(state.selected.sort, 'lastwatched');
        loadNextPage();
        assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [[{
            action: 'LibraryWithFilters', args: { action: 'LoadNextPage' },
        }, model]]);
    });
}

test('pagination callbacks follow a changed model on the same core', () => {
    const h = harness();
    h.render('library');
    const [, current] = h.render('continue_watching');
    current();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0][1], 'continue_watching');
});

test('pagination callbacks follow a changed core for the same model', () => {
    const h = harness();
    h.render('continue_watching');
    const replacementCalls = [];
    const [, current] = h.render('continue_watching', {
        transport: { dispatch: (...args) => replacementCalls.push(args) },
    });
    current();
    assert.equal(h.calls.length, 0);
    assert.equal(replacementCalls.length, 1);
    assert.equal(replacementCalls[0][1], 'continue_watching');
});
