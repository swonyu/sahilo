const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const ts = require('typescript');
const policy = require('../src/routes/Calendar/releasePolicy');
const copyOf = require('../src/routes/Calendar/releaseCopy').releaseCopy;
const source = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/Calendar/ReleasesCalendar'), 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join(' ') : value && typeof value === 'object' ? text(value.children) : typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const flush = () => new Promise(resolve => setImmediate(resolve));
const currentMonth = new Date().toISOString().slice(0, 7);
const response = (title = 'Fixture release', extras = {}) => policy.normalizeReleaseResponse({ events: [{ id: title, title, kind: 'movie', date: `${currentMonth}-10`, startsAt: null, precision: 'date', releaseKind: 'release', provider: null, region: null, season: null, episode: null, source: { name: 'Cinemeta', url: 'https://www.imdb.com/title/tt123/' }, detailsHref: '#/detail/movie/tt123' }], sources: [{ id: 'cinemeta', label: 'Cinemeta', status: 'partial', attributionUrl: 'https://www.stremio.com/' }], fetchedAt: new Date().toISOString(), stale: false, coverage: { from: `${currentMonth}-10`, to: `${currentMonth}-16`, note: 'episode-week-and-movie-month' }, ...extras });
// `settings.now` fixes the device clock (Date.now) and `settings.initialMonth` replaces the default month prop.
function harness(language = 'en', settings = {}) {
    const slots = [], calls = [], jobs = [], navigations = [], timers = new Map(), focused = [];
    let cursor = 0, tree, timerId = 0, now = settings.now ?? Date.now();
    // Several effects listen to the same event, so keep every handler and remove exactly the one passed.
    const listeners = new Map();
    const listen = {
        addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
        removeEventListener(name, fn) { const set = listeners.get(name); set?.delete(fn); if (set && !set.size) listeners.delete(name); },
    };
    const document = { hidden: false, ...listen };
    class TestDate extends Date { static now() { return now; } }
    const react = {
        createElement(type, attrs, ...children) { attrs ||= {}; if (attrs.ref) attrs.ref.current = { querySelector: selector => ({ focus: () => focused.push(selector) }) }; return { type, attrs, children }; },
        useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
        useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
        useEffect(effect, deps) { const index = cursor++; if (!slots[index] || deps.some((v, i) => v !== slots[index].deps[i])) jobs.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; }); },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, { module, console, AbortController, Intl, URLSearchParams, Date: TestDate, document, window: listen,
        setTimeout(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; }, clearTimeout(id) { timers.delete(id); },
        require(name) {
            if (name === 'react') return react;
            if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language } }) };
            if (name === 'stremio-router') return { useNavigateWithOrigin: () => ({ navigateWithOrigin: href => navigations.push(href) }) };
            if (name === './ReleasesCalendar.less') return new Proxy({}, { get: (_, key) => key });
            if (name === './LanguageReleases') return 'LanguageReleases';
            if (name === './releaseClient') return { TTL: 300000, loadReleases: options => new Promise((resolve, reject) => calls.push({ options, resolve, reject })) };
            if (name.startsWith('./')) return require('../src/routes/Calendar/' + name.slice(2));
            return require(name);
        },
    });
    const render = () => { cursor = 0; tree = module.exports({ initialMonth: 'initialMonth' in settings ? settings.initialMonth : currentMonth }); while (jobs.length) jobs.shift()(); return tree; };
    render();
    return { render, calls, timers, navigations, focused, document, listeners, advance(ms) { now += ms; }, dispatch(name) { for (const fn of Array.from(listeners.get(name) || [])) fn(); },
        // Run a pending timer once, the way the browser would when it expires.
        fire(ms) { const [id, timer] = [...timers].find(([, entry]) => entry.ms === ms); timers.delete(id); timer.fn(); },
        get tree() { return tree; }, close() { for (const slot of slots) slot?.cleanup?.(); },
        changeRegion(value) { nodes(tree).find(node => node.type === 'select' && node.attrs.value === calls.at(-1).options.region).attrs.onChange({ target: { value } }); render(); },
    };
}
test('release view defaults SA, shows honest date-only/partial/coverage metadata and separate details navigation', async () => {
    const h = harness(); assert.equal(h.calls[0].options.region, 'SA'); assert.match(text(h.tree), /Loading release dates/);
    h.calls[0].resolve(response()); await flush(); h.render();
    assert.match(text(h.tree), /Time not confirmed/); assert.match(text(h.tree), /Platform not confirmed/);
    // A movie row with no country is "Market unconfirmed"; the old copy wrongly read a missing country as worldwide.
    assert.match(text(h.tree), /Market unconfirmed/); assert.match(text(h.tree), /Playback availability is not confirmed/); assert.doesNotMatch(text(h.tree), /Worldwide source|Global schedule/);
    assert.match(text(h.tree), /partial data/); assert.match(text(h.tree), /not a complete cinema/);
    assert.doesNotMatch(text(h.tree), /00:00|Watch now/);
    const details = nodes(h.tree).find(node => node.type === 'a' && node.attrs.href === '#/detail/movie/tt123');
    details.attrs.onClick({ button: 0, preventDefault() {} }); assert.deepEqual(h.navigations, ['#/detail/movie/tt123']);
    h.close();
});
test('region switch immediately hides old events and aborted late responses cannot overwrite the new view', async () => {
    const h = harness(); h.calls[0].resolve(response('Saudi fixture')); await flush(); h.render();
    h.changeRegion('US'); assert.equal(h.calls[0].options.signal.aborted, true); assert.doesNotMatch(text(h.tree), /Saudi fixture/);
    h.changeRegion('JP'); assert.equal(h.calls[1].options.signal.aborted, true);
    h.calls[1].resolve(response('Obsolete US fixture')); await flush(); h.render(); assert.doesNotMatch(text(h.tree), /Obsolete/);
    h.calls[2].resolve(response('Japanese fixture')); await flush(); h.render(); assert.match(text(h.tree), /Japanese fixture/); h.close();
});
test('day selection moves bounded window, unqueried dates are never announced as empty, keyboard arrows move focus', () => {
    const h = harness('ar');
    const day = nodes(h.tree).find(node => node.attrs['data-date'] === `${currentMonth}-20`);
    assert.doesNotMatch(day.attrs['aria-label'], /0 حدث/);
    day.attrs.onKeyDown({ key: 'ArrowLeft', preventDefault() {} }); assert.match(h.focused[0], /-21/);
    day.attrs.onClick(); h.render(); assert.equal(h.calls.at(-1).options.start, `${currentMonth}-20`);
    assert.equal(h.tree.attrs.dir, 'rtl'); assert.match(text(h.tree), /لا يعني ذلك خلو/); h.close();
});
test('30-second deadline cancels transport and a late successful response cannot clear the error', async () => {
    const h = harness(); const timer = [...h.timers.values()][0]; assert.equal(timer.ms, 30000); timer.fn(); h.render();
    assert.equal(h.calls[0].options.signal.aborted, true); assert.match(text(h.tree), /could not be refreshed/);
    h.calls[0].resolve(response('Late fixture')); await flush(); h.render(); assert.doesNotMatch(text(h.tree), /Late fixture/); h.close();
});
test('movie filter has an explicit verified-empty state and stale responses stay labelled', async () => {
    const h = harness(); h.calls[0].resolve(response('unused', { events: [], stale: true })); await flush(); h.render();
    nodes(h.tree).find(node => node.type === 'select' && node.attrs.value === 'all').attrs.onChange({ target: { value: 'movie' } }); h.render();
    assert.match(text(h.tree), /No movie dates/); assert.match(text(h.tree), /older saved response/); h.close();
});
test('older source events remain disclosed beside the provider status', async () => {
    const h = harness();
    h.calls[0].resolve(response('Retained fixture', { sources: [{ id: 'tvmaze', label: 'TVmaze', status: 'unavailable', stale: true, retainedFetchedAt: new Date(Date.now() - 3600000).toISOString(), attributionUrl: 'https://www.tvmaze.com/api' }] }));
    await flush(); h.render();
    assert.match(text(h.tree), /Unavailable\s+· includes older saved events/);
    h.close();
});
test('movie view says pending instead of claiming a verified empty calendar when its provider is held', async () => {
    const h = harness();
    h.calls[0].resolve(response('unused', { events: [], sources: [
        { id: 'cinemeta', label: 'Movie dates', status: 'unavailable', pending: true, attributionUrl: null },
    ] }));
    await flush(); h.render();
    nodes(h.tree).find(node => node.type === 'select' && node.attrs.value === 'all').attrs.onChange({ target: { value: 'movie' } }); h.render();
    assert.match(text(h.tree), /Movie release dates are pending provider permission/);
    assert.match(text(h.tree), /Pending permission/);
    h.close();
});
test('tab wrapper keeps one shell, defaults Releases and mounts library only after an explicit tab action', () => {
    const code = ts.transpileModule(fs.readFileSync(require.resolve('../src/routes/Calendar/Calendar.tsx'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
    let location = { pathname: '/calendar', search: '' };
    const shell = () => null, library = () => null, releases = () => null;
    const module = { exports: {} };
    const react = { createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }), useRef: value => ({ current: value }) };
    vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, require(name) {
        if (name === 'react') return react;
        if (name === 'react-router') return { useLocation: () => location, useNavigate: () => next => { location = next; }, useParams: () => ({}) };
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language: 'ar' } }) };
        if (name === 'stremio/components') return { MainNavBars: shell };
        if (name === './LibraryCalendar') return library;
        if (name === './ReleasesCalendar') return releases;
        if (name === './releaseCopy') return { releaseCopy: copyOf };
        if (name === './Calendar.less') return {};
        throw new Error(name);
    } });
    let tree = module.exports.default(); assert.equal(tree.type, shell); assert.equal(nodes(tree).filter(node => node.type === library).length, 0); assert.equal(nodes(tree).filter(node => node.type === releases).length, 1);
    const tabs = nodes(tree).filter(node => node.attrs.role === 'tab'); tabs[0].attrs.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
    assert.match(location.search, /view=library/); tree = module.exports.default(); assert.equal(tree.type, shell); assert.equal(nodes(tree).filter(node => node.type === library).length, 1);
    assert.match(text(tree), /مكتبتي/);
});

test('changing device zone invalidates the request even when the visible dates are unchanged', async () => {
    const prior = process.env.TZ;
    let h;
    try {
        process.env.TZ = 'UTC'; h = harness('en', { now: Date.parse('2026-11-13T12:00:00Z') });
        assert.equal(h.calls[0].options.timeZone, 'UTC');
        process.env.TZ = 'Asia/Riyadh'; h.dispatch('focus'); h.render();
        assert.equal(h.calls.length, 2);
        assert.equal(h.calls[1].options.timeZone, 'Asia/Riyadh');
        assert.equal(h.calls[0].options.signal.aborted, true);
    } finally { h?.close(); if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});

test('large schedules render 24 cards first, paginate explicitly and reset on kind/window/region changes', async () => {
    const h = harness();
    const makeLarge = () => response('unused', { events: Array.from({ length: 189 }, (_, index) => ({
        id: `event-${index}`, title: `Release ${index}`, kind: index % 3 === 0 ? 'anime' : 'episode', date: `${currentMonth}-${index < 24 ? '10' : '11'}`,
        precision: 'date', source: { name: 'TVmaze', url: 'https://www.tvmaze.com/episodes/1' },
    })) });
    const articles = () => nodes(h.tree).filter(node => node.type === 'article').length;
    h.calls[0].resolve(makeLarge()); await flush(); h.render();
    assert.equal(articles(), 24); assert.match(text(h.tree), /Showing 24 of 189 events/);
    assert.match(nodes(h.tree).find(node => node.attrs['data-date'] === `${currentMonth}-11`).attrs['aria-label'], /165 events/);
    nodes(h.tree).find(node => node.type === 'button' && node.children.includes('Show more')).attrs.onClick(); h.render(); assert.equal(articles(), 48);
    nodes(h.tree).find(node => node.type === 'select' && node.attrs.value === 'all').attrs.onChange({ target: { value: 'anime' } }); h.render();
    assert.equal(articles(), 24); assert.match(text(h.tree), /Showing 24 of 63 events/);
    nodes(h.tree).find(node => node.type === 'button' && node.children.includes('Show more')).attrs.onClick(); h.render(); assert.equal(articles(), 48);
    const previousRequest = h.calls.at(-1), previousCount = h.calls.length;
    // Pinning the current Today window is not a window change, including on the 20th.
    nodes(h.tree).find(node => node.attrs['data-date'] === previousRequest.options.start).attrs.onClick(); h.render();
    assert.equal(h.calls.length, previousCount); assert.equal(articles(), 48);
    const nextStart = previousRequest.options.start === `${currentMonth}-20` ? `${currentMonth}-21` : `${currentMonth}-20`;
    nodes(h.tree).find(node => node.attrs['data-date'] === nextStart).attrs.onClick(); h.render();
    assert.equal(h.calls.length, previousCount + 1, 'a different window must start a new request');
    assert.equal(h.calls.at(-1).options.start, nextStart); assert.equal(previousRequest.options.signal.aborted, true);
    h.calls.at(-1).resolve(makeLarge()); await flush(); h.render(); assert.equal(articles(), 24);
    nodes(h.tree).find(node => node.type === 'button' && node.children.includes('Show more')).attrs.onClick(); h.render(); assert.equal(articles(), 48);
    h.changeRegion('US'); h.calls.at(-1).resolve(makeLarge()); await flush(); h.render(); assert.equal(articles(), 24); h.close();
});

test('automatic refresh is visible-only, refreshes expired data on return, and cleans timers/listeners', async () => {
    const h = harness(); h.calls[0].resolve(response()); await flush(); h.render();
    assert.ok([...h.timers.values()].some(timer => timer.ms === 600000));
    h.document.hidden = true; h.dispatch('visibilitychange');
    assert.equal([...h.timers.values()].some(timer => timer.ms === 600000), false);
    h.advance(600001); h.dispatch('focus'); h.render(); assert.equal(h.calls.length, 1);
    h.document.hidden = false; h.dispatch('visibilitychange'); h.render();
    assert.equal(h.calls.length, 2); assert.equal(h.calls[1].options.force, true);
    h.dispatch('focus'); h.render(); assert.equal(h.calls.length, 2);
    h.calls[1].resolve(response()); await flush(); h.render();
    h.advance(600001);
    const [timerId, timer] = [...h.timers].find(([, timer]) => timer.ms === 600000);
    h.timers.delete(timerId); timer.fn(); h.render(); assert.equal(h.calls.length, 3);
    h.close(); assert.equal(h.timers.size, 0); assert.equal(h.listeners.size, 0);
});


// --- Automatic date labels, Today window and freshness. These use a fixed device clock (settings.now) and local-time dates. ---
const DAY_MS = 24 * 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const noon = new Date(2026, 10, 13, 12, 0, 0).getTime();
const lateNight = new Date(2026, 10, 13, 23, 59, 30).getTime();
const dated = (id, date, extra = {}) => ({ id, title: id, kind: 'episode', date, startsAt: null, precision: 'date', releaseKind: 'streaming', provider: 'Fixture TV', region: null,
    season: 1, episode: 2, source: { name: 'TVmaze', url: 'https://www.tvmaze.com/episodes/1' }, detailsHref: null, ...extra });
const snapshotAt = (now, events) => policy.normalizeReleaseResponse({ events, sources: [{ id: 'tvmaze', label: 'TVmaze', status: 'ok', attributionUrl: 'https://www.tvmaze.com/api' }],
    fetchedAt: iso(now), checkedAt: iso(now), nextRefreshAt: iso(now + 3600_000), stale: false, coverage: { from: '2026-11-13', to: '2026-11-19', note: 'episode-week-and-movie-month' } });
const button = (h, label) => nodes(h.tree).find((node) => node.type === 'button' && node.children.includes(label));
const dayButton = (h, date) => nodes(h.tree).find((node) => node.attrs['data-date'] === date);
const headings = (h) => nodes(h.tree).filter((node) => node.type === 'h3').map(text);
const articleOf = (h, title) => nodes(h.tree).filter((node) => node.type === 'article').find((node) => text(node).includes(title));
// Resolve the first request, then pin 13 November so later clock changes cannot move the window.
const pinnedWith = async (now, events) => {
    const h = harness('en', { now, initialMonth: undefined });
    h.calls[0].resolve(snapshotAt(now, events)); await flush(); h.render();
    dayButton(h, '2026-11-13').attrs.onClick(); h.render();
    return h;
};

test('following Today advances the requested window at local midnight and across a month boundary', async () => {
    const h = harness('en', { now: lateNight, initialMonth: undefined });
    assert.equal(h.calls[0].options.month, '2026-11'); assert.equal(h.calls[0].options.start, '2026-11-13');
    h.advance(60_000); h.fire(60000); h.render();
    assert.equal(h.calls.length, 2); assert.equal(h.calls[0].options.signal.aborted, true);
    assert.equal(h.calls[1].options.month, '2026-11'); assert.equal(h.calls[1].options.start, '2026-11-14');
    assert.match(dayButton(h, '2026-11-14').attrs.className, /today/); assert.equal(dayButton(h, '2026-11-14').attrs['aria-current'], 'date');
    h.close();
    const endOfMonth = new Date(2026, 10, 30, 23, 59, 30).getTime();
    const edge = harness('en', { now: endOfMonth, initialMonth: undefined });
    assert.equal(edge.calls[0].options.start, '2026-11-30');
    edge.advance(60_000); edge.fire(60000); edge.render();
    assert.equal(edge.calls[1].options.month, '2026-12'); assert.equal(edge.calls[1].options.start, '2026-12-01');
    assert.equal(nodes(edge.tree).find((node) => node.type === 'input').attrs.value, '2026-12');
    edge.close();
});

test('Today is the device-local date rather than the UTC date, and the month field stays inside the gateway UTC bounds', () => {
    const previous = process.env.TZ;
    try {
        process.env.TZ = 'Pacific/Kiritimati'; // UTC+14: 21:30 UTC on the 13th is already the 14th
        const ahead = harness('en', { now: Date.parse('2026-11-13T21:30:00Z'), initialMonth: undefined });
        assert.equal(ahead.calls[0].options.start, '2026-11-14'); ahead.close();
        const monthAhead = harness('en', { now: Date.parse('2026-11-30T12:00:00Z'), initialMonth: undefined });
        assert.equal(monthAhead.calls[0].options.month, '2026-12'); assert.equal(monthAhead.calls[0].options.start, '2026-12-01');
        const input = nodes(monthAhead.tree).find((node) => node.type === 'input');
        assert.equal(input.attrs.min, '2026-10'); assert.equal(input.attrs.max, '2027-02'); monthAhead.close();
        process.env.TZ = 'Pacific/Pago_Pago'; // UTC-11: 05:00 UTC on 1 December is still 30 November
        const behind = harness('en', { now: Date.parse('2026-12-01T05:00:00Z'), initialMonth: undefined });
        assert.equal(behind.calls[0].options.month, '2026-11'); assert.equal(behind.calls[0].options.start, '2026-11-30');
        const behindInput = nodes(behind.tree).find((node) => node.type === 'input');
        assert.ok(behindInput.attrs.min <= '2026-11' && '2026-11' <= behindInput.attrs.max); behind.close();
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test('choosing a day pins the window: labels still advance at midnight with no network poll, and Today opts back in', async () => {
    const h = harness('en', { now: lateNight, initialMonth: undefined });
    h.calls[0].resolve(snapshotAt(lateNight, [dated('Tonight', '2026-11-13'), dated('Tomorrow', '2026-11-14')])); await flush(); h.render();
    assert.match(headings(h)[0], /Nov 13.*Today/); assert.match(headings(h)[1], /Nov 14.*Upcoming/);
    dayButton(h, '2026-11-13').attrs.onClick(); h.render();
    assert.equal(h.calls.length, 1, 'pinning the window the user already sees must not reload it');
    h.advance(60_000); h.fire(60000); h.render();
    assert.equal(h.calls.length, 1, 'the date labels changed without a request');
    assert.match(headings(h)[0], /Nov 13.*Past/); assert.match(headings(h)[1], /Nov 14.*Today/);
    assert.match(dayButton(h, '2026-11-14').attrs.className, /today/); assert.doesNotMatch(dayButton(h, '2026-11-13').attrs.className, /today/);
    assert.equal(dayButton(h, '2026-11-13').attrs['aria-pressed'], true, 'the selected window stays on 13 November');
    // A month choice pins too, and Today returns to the moving window.
    button(h, 'Today').attrs.onClick(); h.render();
    assert.equal(h.calls.length, 2); assert.equal(h.calls[1].options.start, '2026-11-14');
    h.advance(DAY_MS); h.fire(60000); h.render();
    assert.equal(h.calls.length, 3); assert.equal(h.calls[2].options.start, '2026-11-15', 'following Today keeps advancing');
    h.close();
});

test('the minute clock runs only while the page is visible and cleans up its timer and listeners', async () => {
    const h = harness('en', { now: noon, initialMonth: undefined });
    h.calls[0].resolve(snapshotAt(noon, [])); await flush(); h.render();
    const clocks = () => [...h.timers.values()].filter((timer) => timer.ms === 60000).length;
    assert.equal(clocks(), 1);
    h.document.hidden = true; h.dispatch('visibilitychange');
    assert.equal(clocks(), 0); assert.equal(h.timers.size, 0, 'no timer of any kind runs while hidden');
    h.advance(2 * DAY_MS); h.dispatch('focus'); h.render();
    assert.match(dayButton(h, '2026-11-13').attrs.className, /today/, 'a hidden page does no clock work');
    assert.equal(h.calls.length, 1);
    h.document.hidden = false; h.dispatch('visibilitychange'); h.render();
    assert.equal(clocks(), 1); assert.match(dayButton(h, '2026-11-15').attrs.className, /today/, 'returning to the page re-reads the clock at once');
    assert.equal(h.calls.at(-1).options.start, '2026-11-15');
    h.close(); assert.equal(h.timers.size, 0); assert.equal(h.listeners.size, 0);
});

test('a failed refresh keeps a still-valid same-window result marked stale and removes it once it expires', async () => {
    const h = await pinnedWith(noon, [dated('Kept row', '2026-11-13')]);
    assert.match(text(h.tree), /Kept row/); assert.doesNotMatch(text(h.tree), /Older saved entry/);
    button(h, 'Refresh').attrs.onClick(); h.render();
    assert.equal(h.calls.length, 2); assert.equal(h.calls[1].options.force, true);
    h.calls[1].reject(Object.assign(new Error('offline'), { cached: null })); await flush(); h.render();
    assert.match(text(h.tree), /could not be refreshed/); assert.match(text(h.tree), /Kept row/);
    assert.match(text(h.tree), /Older saved entry/); assert.match(text(h.tree), /older saved response/);
    h.advance(25 * 3600_000); h.fire(60000); h.render();
    assert.doesNotMatch(text(h.tree), /Kept row/, 'the old same-key result must not stay forever');
    assert.equal(h.calls.length, 2, 'expiry on a clock tick needs no request'); assert.match(text(h.tree), /could not be refreshed/);
    h.close();
});

test('the 30-second deadline keeps a valid result as stale, later removes it, and a late response cannot revive it', async () => {
    const h = await pinnedWith(noon, [dated('Kept row', '2026-11-13')]);
    button(h, 'Refresh').attrs.onClick(); h.render();
    h.fire(30000); h.render();
    assert.equal(h.calls[1].options.signal.aborted, true);
    assert.match(text(h.tree), /could not be refreshed/); assert.match(text(h.tree), /Kept row/); assert.match(text(h.tree), /Older saved entry/);
    h.advance(25 * 3600_000); h.fire(60000); h.render();
    assert.doesNotMatch(text(h.tree), /Kept row/);
    h.calls[1].resolve(snapshotAt(noon + 25 * 3600_000, [dated('Late row', '2026-11-13')])); await flush(); h.render();
    assert.doesNotMatch(text(h.tree), /Late row/); h.close();
});

test('data that already expired when a refresh fails is removed immediately, without waiting for a clock tick', async () => {
    const h = await pinnedWith(noon, [dated('Kept row', '2026-11-13')]);
    h.advance(25 * 3600_000);
    button(h, 'Refresh').attrs.onClick(); h.render();
    h.calls[1].reject(new Error('offline')); await flush(); h.render();
    assert.doesNotMatch(text(h.tree), /Kept row/); assert.match(text(h.tree), /could not be refreshed/); h.close();
});

test('retained events expire individually on a clock tick while fresh events stay', async () => {
    const h = harness('en', { now: noon, initialMonth: undefined });
    h.calls[0].resolve(snapshotAt(noon, [dated('Fresh row', '2026-11-13', { fetchedAt: iso(noon) }),
        dated('Closing row', '2026-11-13', { stale: true, fetchedAt: iso(noon - DAY_MS + 90_000) })])); await flush(); h.render();
    assert.match(text(h.tree), /Fresh row/); assert.match(text(h.tree), /Closing row/);
    assert.match(text(articleOf(h, 'Closing row')), /Older saved entry/); assert.doesNotMatch(text(articleOf(h, 'Fresh row')), /Older saved entry/);
    assert.match(text(h.tree), /1 entry is older saved data/);
    h.advance(2 * 60_000); h.fire(60000); h.render();
    assert.match(text(h.tree), /Fresh row/); assert.doesNotMatch(text(h.tree), /Closing row|Older saved entry/);
    assert.equal(h.calls.length, 1); h.close();
});

test('market labels separate selected, original, worldwide-feed global and unconfirmed rows without implying playback', async () => {
    const h = harness('en', { now: noon, initialMonth: undefined });
    h.calls[0].resolve(snapshotAt(noon, [dated('Selected row', '2026-11-13', { region: 'SA', scope: 'market' }), dated('Original row', '2026-11-13', { region: 'JP', scope: 'market' }),
        dated('Global row', '2026-11-14', { region: null, scope: 'global' }), dated('Countryless row', '2026-11-14', { region: null })])); await flush(); h.render();
    assert.match(text(articleOf(h, 'Selected row')), /Selected market: Saudi Arabia/);
    assert.match(text(articleOf(h, 'Original row')), /Original market: Japan/);
    assert.match(text(articleOf(h, 'Global row')), /Global schedule \(availability unconfirmed\)/); assert.doesNotMatch(text(articleOf(h, 'Global row')), /Saudi|Selected market/);
    assert.match(text(articleOf(h, 'Countryless row')), /Market unconfirmed/); assert.doesNotMatch(text(articleOf(h, 'Countryless row')), /Global|Selected market|Original market/);
    for (const title of ['Selected row', 'Original row', 'Global row', 'Countryless row']) assert.match(text(articleOf(h, title)), /Playback availability is not confirmed/);
    assert.doesNotMatch(text(h.tree), /\bReleased\b|\bLive\b|Worldwide source/);
    h.changeRegion('US'); h.calls.at(-1).resolve(snapshotAt(noon, [dated('Selected row', '2026-11-13', { region: 'SA', scope: 'market' })])); await flush(); h.render();
    assert.match(text(articleOf(h, 'Selected row')), /Original market: Saudi Arabia/, 'the same row is only "selected" for its own selected region');
    h.close();
});

test('exact timestamps show in the disclosed device zone while date-only releases keep their announced date', async () => {
    const previous = process.env.TZ; process.env.TZ = 'Asia/Riyadh';
    try {
        const now = new Date(2026, 10, 13, 12, 0, 0).getTime();
        const h = harness('en', { now, initialMonth: undefined });
        h.calls[0].resolve(snapshotAt(now, [dated('Timed row', '2026-11-13', { precision: 'time', startsAt: '2026-11-13T21:30:00.000Z' }), dated('Dated row', '2026-11-14')])); await flush(); h.render();
        const times = nodes(h.tree).filter((node) => node.type === 'time');
        const exact = times.find((node) => node.attrs.dateTime === '2026-11-13T21:30:00.000Z'), plain = times.find((node) => node.attrs.dateTime === '2026-11-14');
        assert.match(text(exact), /\d{1,2}:\d{2}/); assert.doesNotMatch(text(plain), /\d:\d\d/); assert.match(text(plain), /Nov 14, 2026/);
        assert.match(text(articleOf(h, 'Timed row')), /Your local time/); assert.match(text(articleOf(h, 'Dated row')), /Time not confirmed/);
        assert.match(text(h.tree), /Device time zone/);
        // 21:30 UTC is already the 14th in Riyadh, so both rows share the 14 November group, which is still upcoming at noon on the 13th.
        assert.equal(headings(h).length, 1); assert.match(headings(h)[0], /Nov 14.*Upcoming/);
        h.close();
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test('freshness is disclosed honestly: last source fetch and the earliest next gateway refresh, with no live claim', async () => {
    const h = harness('en', { now: noon, initialMonth: undefined });
    h.calls[0].resolve(snapshotAt(noon, [dated('Row', '2026-11-13')])); await flush(); h.render();
    const line = text(nodes(h.tree).find((node) => node.attrs.className === 'freshness'));
    assert.match(line, /Source data fetched/); assert.match(line, /Next source refresh no earlier than/);
    assert.match(text(nodes(h.tree).find((node) => node.type === 'details')), /not live data/);
    h.advance(2 * 3600_000); h.fire(60000); h.render();
    assert.match(text(nodes(h.tree).find((node) => node.attrs.className === 'freshness')), /refresh is due/, 'an elapsed refresh time is reported as due, not as a future time');
    h.close();
});

test('source details default collapsed with date-window summary and warnings kept outside; month field precedes navigation row', async () => {
    const h = harness(); h.calls[0].resolve(response('Fixture', { stale: true })); await flush(); h.render();
    const disclosure = nodes(h.tree).find(node => node.type === 'details');
    assert.equal(disclosure.attrs.open, undefined);
    const summary = nodes(disclosure).find(node => node.type === 'summary');
    assert.match(text(summary), /Sources and coverage/); assert.match(text(summary), /10/); assert.match(text(summary), /16/);
    assert.match(text(disclosure), /Cinemeta/); assert.match(text(disclosure), /not a complete cinema/);
    const status = nodes(h.tree).find(node => node.attrs.role === 'status');
    assert.match(text(status), /older saved response/); assert.match(text(status), /partial data/);
    assert.equal(nodes(disclosure).includes(status), false);
    const controls = nodes(h.tree).find(node => node.attrs.className === 'month-controls');
    assert.equal(controls.children[0].type, 'label');
    assert.equal(controls.children.filter(node => node?.type === 'button').length, 3);
    h.close();
});

test('cold source failure keeps provider status and retry detail without claiming an empty schedule', async () => {
    const h = harness();
    const data = policy.pruneSnapshot(response('unused', { events: [], fetchedAt: null, checkedAt: new Date().toISOString(), nextRefreshAt: new Date(Date.now() + 300000).toISOString(), sources: [
        { id: 'tvmaze', label: 'TVmaze', status: 'unavailable', attributionUrl: 'https://www.tvmaze.com/api' },
        { id: 'cinemeta', label: 'Movie dates', status: 'unavailable', pending: true }
    ] }));
    h.calls[0].resolve(data); await flush(); h.render();
    assert.match(text(h.tree), /could not be refreshed/); assert.match(text(h.tree), /Last gateway check/);
    assert.match(text(h.tree), /Pending permission/); assert.match(text(h.tree), /Unavailable/);
    assert.doesNotMatch(text(h.tree), /0 events|No movie dates|No reported releases/);
    h.close();
});

test('a held movie provider does not report a partial TV schedule when active sources succeeded', async () => {
    const h = harness();
    h.calls[0].resolve(response('Fresh fixture', { sources: [
        { id: 'tvmaze', label: 'TVmaze', status: 'ok' },
        { id: 'cinemeta', label: 'Movie dates', status: 'unavailable', pending: true }
    ] }));
    await flush(); h.render();
    assert.doesNotMatch(text(h.tree), /Some sources returned partial/); assert.match(text(h.tree), /Pending permission/);
    h.close();
});
