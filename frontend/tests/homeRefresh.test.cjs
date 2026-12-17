const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const base = path.resolve(__dirname, '../src/routes/Board');
const NOW = Date.parse('2026-11-11T12:00:00Z');
const listen = () => {
    const events = new Map();
    return { addEventListener(name, fn) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); },
        removeEventListener(name, fn) { events.get(name)?.delete(fn); },
        emit(name, value = {}) { for (const fn of events.get(name) || []) fn(value); },
        count() { return [...events.values()].reduce((n, rows) => n + rows.size, 0); } };
};
function hooks() {
    const slots = []; let cursor = 0, pending = [];
    const react = {
        useState(initial) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, (next) => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }]; },
        useEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((value, index) => value !== old.deps[index])) pending.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
        useMemo(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((value, index) => value !== old.deps[index])) slots[i] = { deps, value: fn() }; return slots[i].value; },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    };
    return { react, render(fn) { cursor = 0; pending = []; const result = fn(); pending.forEach((run) => run()); return result; }, dispose() { slots.forEach((slot) => slot?.cleanup?.()); } };
}
function load(name, replacements, globals = {}) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(base, name), 'utf8'), { module, exports: module.exports,
        setTimeout, clearTimeout, setInterval, clearInterval, Date, AbortController, ...globals,
        require(id) { return replacements[id] || require(path.resolve(base, id)); } }, { filename: name });
    return module.exports;
}
const candidates = [
    { id: 'tt1', name: 'Crime watched', type: 'movie', genres: ['Crime'], imdbRating: '8.5', background: 'one' },
    { id: 'tt2', name: 'Crime next', type: 'movie', genres: ['Crime'], imdbRating: '8.5', background: 'two' },
    { id: 'tt3', name: 'Comedy watched', type: 'movie', genres: ['Comedy'], imdbRating: '8.5', background: 'three' },
    { id: 'tt4', name: 'Comedy next', type: 'movie', genres: ['Comedy'], imdbRating: '8.5', background: 'four' },
];
const library = (id) => JSON.stringify({ items: { [id]: { _id: id, type: 'movie', _mtime: new Date(NOW).toISOString(),
    state: { lastWatched: new Date(NOW).toISOString(), timeWatched: 3600000, duration: 5400000 } } } });

test('same-tab library writes refresh actual recommendation hook, including recent-only state', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
    const data = new Map([['streamio-account', 'alice']]), window = { ...listen(), localStorage: { getItem: (key) => data.get(key) || null } }, document = { ...listen(), hidden: false };
    const h = hooks(); let active = 'alice';
    const useRecommendations = load('useRecommendations.js', { react: h.react, 'stremio/core/accountStorage': { getActiveAccountId: () => active } }, { window, document });
    const render = () => h.render(() => useRecommendations(candidates));
    const initial = render(); assert.equal(initial.personalized, false);
    data.set('library_recent', library('tt1')); window.emit('streamio:library-updated'); t.mock.timers.tick(1000);
    assert.equal(render().items[0].id, 'tt2');
    data.set('library_recent', library('tt3')); window.emit('streamio:library-updated'); t.mock.timers.tick(1000);
    assert.equal(render().items[0].id, 'tt4');
    assert.equal(data.has('library'), false, 'recent-only events must not require a full library snapshot');
    data.delete('library_recent'); window.emit('streamio:library-updated'); t.mock.timers.tick(1000);
    assert.deepEqual(render().items, initial.items, 'clearing history resets the local profile');
    data.set('library_recent', library('tt1')); window.emit('streamio:library-updated'); t.mock.timers.tick(1000); render();
    active = null; window.emit('streamio:account-updated');
    assert.equal(render().personalized, false, 'logout/loading must clear immediately');
    active = 'bob'; data.set('streamio-account', 'bob'); data.delete('library_recent'); window.emit('storage', { key: 'streamio-account' });
    assert.equal(render().personalized, false, 'new account does not inherit previous ranking');
    window.emit('streamio:library-updated'); h.dispose(); t.mock.timers.tick(1000);
    assert.equal(window.count(), 0); assert.equal(document.count(), 0);
});

test('account ownership mismatch is cleared immediately before debounce and rehydration reranks', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
    const data = new Map([['streamio-account', 'alice'], ['library_recent', library('tt1')]]);
    const window = { ...listen(), localStorage: { getItem: (key) => data.get(key) || null } }, document = { ...listen(), hidden: false };
    const h = hooks(); let active = 'alice';
    const hook = load('useRecommendations.js', { react: h.react, 'stremio/core/accountStorage': { getActiveAccountId: () => active } }, { window, document });
    const render = () => h.render(() => hook(candidates)); render(); assert.equal(render().items[0].id, 'tt2');
    data.set('streamio-account', 'bob'); window.emit('storage', { key: 'streamio-account' });
    assert.equal(render().personalized, false);
    active = 'bob'; data.set('library_recent', library('tt3')); window.emit('streamio:account-updated');
    assert.equal(render().items[0].id, 'tt4'); h.dispose();
});

test('catalogue refreshes after TTL without reload and pauses network requests while hidden', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
    const window = listen(), document = { ...listen(), hidden: false }, h = hooks(); let calls = 0;
    const loader = async () => { calls++; return { items: [{ id: `tt${calls}`, type: 'movie' }], loading: false, failures: 0, fetchedAt: Date.now() }; };
    const hook = load('useDiscovery.js', { react: h.react, './discoveryClient': { loadDiscovery: loader } }, { window, document });
    const render = () => h.render(hook); render(); await Promise.resolve(); assert.equal(render().items[0].id, 'tt1');
    t.mock.timers.tick(15 * 60000); render(); await Promise.resolve(); assert.equal(render().items[0].id, 'tt2');
    assert.equal(calls, 2);
    document.hidden = true; t.mock.timers.tick(30 * 60000); render(); await Promise.resolve(); assert.equal(calls, 2);
    document.hidden = false; document.emit('visibilitychange'); render(); await Promise.resolve(); assert.equal(render().items[0].id, 'tt3');
    h.dispose(); t.mock.timers.tick(30 * 60000); assert.equal(calls, 3); assert.equal(window.count(), 0); assert.equal(document.count(), 0);
});

test('storage adapter emits only library notifications and does not add private payloads', () => {
    const data = new Map(), sent = [];
    const module = { exports: {} }, localStorage = { getItem: (key) => data.get(key) || null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
    vm.runInNewContext(fs.readFileSync(path.resolve(base, '../../core/accountStorage.js'), 'utf8'), { module, Event, Map, localStorage,
        window: { dispatchEvent(event) { sent.push(event); } }, require: () => ({ primeWorkspaceAccess() {} }) });
    module.exports.accountStorage.setItem('profile', '{}'); assert.equal(sent.length, 0);
    module.exports.accountStorage.setItem('library_recent', library('tt1')); assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'streamio:library-updated'); assert.equal(sent[0].detail, undefined);
    module.exports.accountStorage.removeItem('library_recent'); assert.equal(sent.length, 2);
    assert.equal(module.exports.getActiveAccountId(), null);
});
