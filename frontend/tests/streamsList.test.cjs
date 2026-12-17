const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const babel = require('@babel/core');
const root = path.join(__dirname, '../src/routes/MetaDetails/StreamsList');
const code = babel.transformSync(fs.readFileSync(path.join(root, 'StreamsList.js'), 'utf8'), {
    babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')],
}).code;

const render = ({ language = 'en', website = true, workspace = { atlas: true, accountId: 'test-account' }, streams = [], direct = true, quality = null, interactive = false, storedFilters = {}, session = new Map(), profile = { auth: null, settings: { playerType: null } } } = {}) => {
    const Button = ({ children, href, title }) => React.createElement(href ? 'a' : 'button', { href, title }, children);
    const Stream = ({ name }) => React.createElement('article', null, name);
    Stream.Placeholder = () => React.createElement('i', null, 'loading placeholder');
    const mocks = {
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        'react-router': { useNavigate: () => () => {}, useParams: () => ({}), useLocation: () => ({ key: 'test', state: null }) },
        './useEpisodeAutoplay': () => ({ status: 'idle', cancel() {} }),
        'stremio-router/toPath': { default: (value) => value },
        'stremio-router': { useGoBack: () => () => {} },
        'react-i18next': { useTranslation: (namespace) => ({ i18n: { language }, t: (key, values = {}) => namespace === 'streamioSources' ? (require(`../src/translations/streamioSources.${language.startsWith('ar') ? 'ar' : 'en'}.json`)[key] || values.defaultValue || key).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]) : key === 'ADDON_CATALOGUE_MORE' ? 'Install addons' : key }) },
        '@stremio/stremio-icons/react': { default: () => null },
        'stremio/components': { Button, Image: () => null, MultiselectMenu: () => null },
        'stremio/core': { useCore: () => ({ transport: {} }) },
        'stremio/core/accountStorage': { isWebsiteAccount: () => website },
        'stremio/common/sourceLabel': require('../src/common/sourceLabel'),
        'stremio/common': { usePlatform: () => ({ name: 'web' }), useProfile: () => profile },
        'stremio/common/useWorkspaceAccess': { default: () => workspace },
        './Stream': Stream,
        './styles': new Proxy({}, { get: (_, key) => key }),
        '../EpisodePicker': { default: () => null },
        '../../Player/subtitleSourceHandoff': require('../src/routes/Player/subtitleSourceHandoff'),
        '../../Player/playbackPolicy': require('../src/routes/Player/playbackPolicy'),
        './streamListState': require('../src/routes/MetaDetails/StreamsList/streamListState'),
        '/assets/images/empty.png': 'empty.png',
    };
    let cursor = 0;
    const states = [];
    const effects = [];
    const localStorage = {
        getItem: (key) => key === 'streamio-direct-playback' ? direct ? '1' : null : storedFilters[key] || JSON.stringify({ version: 1, maxQuality: Number(quality) }),
        setItem: (key, value) => { storedFilters[key] = value; },
    };
    const sessionStorage = {
        getItem: (key) => session.get(key) ?? (key === 'streamio-quality-max' ? quality : null),
        setItem: (key, value) => session.set(key, value),
    };
    const events = new EventTarget();
    const window = { localStorage, sessionStorage, CustomEvent,
        addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events) };
    let effectCleanups = [];
    if (interactive) mocks.react = { ...React,
        useState: (initial) => {
            const index = cursor++;
            if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
            return [states[index], (value) => { states[index] = value; }];
        },
        useMemo: (callback) => callback(), useCallback: (callback) => callback,
        useRef: () => ({ current: null }), useEffect: (effect) => effects.push(effect),
    };
    const context = { module: { exports: {} }, require: (name) => name in mocks ? mocks[name] : require(name),
        localStorage, sessionStorage, window,
    };
    vm.runInNewContext(code, context);
    if (interactive) return {
        window,
        switchAccount: (next) => { workspace = next; },
        draw: (overrides = {}) => {
            cursor = 0;
            effectCleanups.forEach((cleanup) => cleanup?.());
            const tree = context.module.exports({ streams, type: 'movie', video: { id: 'a' }, ...overrides });
            effectCleanups = effects.splice(0).map((effect) => effect());
            const elements = [];
            const visit = (element) => {
                if (!React.isValidElement(element)) return;
                elements.push(element);
                React.Children.forEach(element.props.children, visit);
            };
            visit(tree);
            return { html: renderToStaticMarkup(tree), elements };
        }
    };
    return renderToStaticMarkup(React.createElement(context.module.exports, { streams, type: 'movie' }));
};
const provider = (content = [], type = 'Ready') => ({
    addon: { transportUrl: 'https://open.example.invalid/manifest.json', manifest: { name: 'Open movies' } },
    content: { type, content },
});
const movie = (name = 'Sintel 720p') => ({ name, url: 'https://open.example.invalid/sintel.mp4' });

test('managed owners and viewers see playable sources without any install CTA', () => {
    for (const workspace of [{ atlas: true }, { atlas: false }, null]) {
        const html = render({ workspace, streams: [provider([movie(), movie('Sintel 1080p')])] });
        assert.match(html, /Sintel 720p/);
        assert.match(html, /Sintel 1080p/);
        assert.doesNotMatch(html, /Install addons|#\/addons/);
    }
});

test('native unmanaged guest keeps the original install CTA', () => {
    assert.match(render({ website: false, workspace: null, streams: [provider([movie()])] }), /Install addons/);
});

test('managed source list puts known qualities first and browser-friendly labels before HEVC', () => {
    const html = render({ streams: [provider([movie('Unknown format'), movie('720p HEVC DTS'), movie('720p H264 AAC')])] });
    assert.ok(html.indexOf('<article>720p H264 AAC') < html.indexOf('<article>Unknown format'));
    assert.doesNotMatch(html, /<article>720p HEVC DTS/);
    assert.match(html, /More sources \(1\)/);
    const native = render({ website: false, workspace: null, streams: [provider([movie('Unknown format'), movie('720p HEVC DTS'), movie('720p H264 AAC')])] });
    assert.ok(native.indexOf('<article>Unknown format') < native.indexOf('<article>720p HEVC DTS'));
    assert.ok(native.indexOf('<article>720p HEVC DTS') < native.indexOf('<article>720p H264 AAC'));
    const external = render({ profile: { auth: null, settings: { playerType: 'vlc' } }, streams: [provider([movie('720p HEVC DTS'), movie('720p H264 AAC')])] });
    assert.match(external, /<article>720p HEVC DTS/);
    assert.doesNotMatch(external, /<article>720p H264 AAC/);
    assert.match(external, /More sources \(1\)|Advanced filters/);
});

test('empty providers, provider errors, loading and quality filtering have distinct honest messages', () => {
    const empty = render({ streams: [provider()] });
    assert.match(empty, /returned no sources/);
    assert.match(empty, /Retry sources/);
    assert.doesNotMatch(empty, /maximum quality|Install addons/);
    const failed = render({ streams: [provider([], 'Err')] });
    assert.match(failed, /could not load sources/);
    assert.match(failed, /Retry sources/);
    const loading = render({ streams: [provider([], 'Loading')] });
    assert.match(loading, /Loading your configured sources/);
    assert.doesNotMatch(loading, /Retry sources|Install addons/);
    const quality = render({ quality: '1080', streams: [provider([movie('Sintel 2160p')])] });
    assert.match(quality, /No sources match these filters/);
    assert.match(quality, /Reset filters/);
    assert.doesNotMatch(quality, /Retry sources|Install addons/);
});

test('core EmptyContent is a successful empty response, distinct from transport failure', () => {
    for (const content of ['EmptyContent', { type: 'EmptyContent' }]) {
        const empty = render({ streams: [provider(content, 'Err')] });
        assert.match(empty, /returned no sources for this title/);
        assert.doesNotMatch(empty, /could not load|Install addons/);
    }
    const error = provider({ type: 'Env', content: { code: 503, message: 'private upstream details' } }, 'Err');
    const mixed = render({ streams: [provider('EmptyContent', 'Err'), error] });
    assert.match(mixed, /some providers could not load/);
    assert.doesNotMatch(mixed, /private upstream details/);
    const failed = render({ streams: [error] });
    assert.match(failed, /Your configured providers could not load sources/);
    assert.doesNotMatch(failed, /private upstream details/);
});

test('a title without matching configured providers offers a safe retry, not installation', () => {
    const html = render();
    assert.match(html, /none offers sources for this title/);
    assert.match(html, /Retry sources/);
    assert.doesNotMatch(html, /Install addons|ERR_NO_ADDONS_FOR_STREAMS/);
});

test('direct sites distinguish raw torrents while keeping direct and native torrent sources', () => {
    const torrent = { name: 'Raw source 720p', infoHash: 'a'.repeat(40) };
    const html = render({ streams: [provider([torrent])] });
    assert.match(html, /Only torrent sources were returned/);
    assert.doesNotMatch(html, /<article/);
    const native = render({ website: false, workspace: null, streams: [provider([torrent])] });
    assert.match(native, /Raw source 720p/);
    const direct = render({ streams: [provider([{ ...torrent, ...movie() }])] });
    assert.match(direct, /<article>Sintel 720p/);
});

const { getSourceChoices, getSourceViewKey, getVisibleSources } = require('../src/routes/MetaDetails/StreamsList/streamListState');

test('compact default includes best 4K first; explicit lower caps stay respected', () => {
    const streams = [provider([movie('720p H264 AAC'), movie('4K HEVC DTS'), movie('4K H264 AAC'), movie('1080p H264 AAC')])];
    const standard = render({ streams });
    assert.match(standard, /<article>4K H264 AAC/);
    assert.match(standard, /value="2160" selected=""/);
    const capped = render({ streams, quality: '1080' });
    assert.doesNotMatch(capped, /<article>4K/);
    assert.match(capped, /4K sources listed: 2/);
    assert.ok(standard.indexOf('<article>1080p') < standard.indexOf('<article>720p'));
    const high = render({ streams, quality: '2160' });
    assert.match(high, /value="2160" selected=""/);
    assert.ok(high.indexOf('<article>4K H264 AAC') < high.indexOf('<article>1080p'));
    assert.doesNotMatch(high, /<article>4K HEVC DTS/);
    assert.match(high, /Format hints are not tested playback support/);
});

test('only identical identities are removed; audio, HDR, language and header variants survive expansion', () => {
    const original = movie('4K H264 AAC');
    const variants = [original, { ...original, addonName: 'Another provider', onClick: () => {} },
        { ...original, name: '4K HEVC Dolby Vision DTS' },
        { ...original, behaviorHints: { audioLanguage: 'ar' } },
        { ...original, behaviorHints: { proxyHeaders: { request: { Referer: 'https://example.invalid' } } } },
        { ...original, url: 'https://example.invalid/other.mp4' }];
    const choices = getSourceChoices(variants, 2160);
    assert.equal(choices.all.length, 5);
    assert.equal(choices.best.length, 1);
    assert.equal(choices.hiddenCount, 4);
    assert.equal(choices.all[0], original);
    const key = getSourceViewKey('movie-a', 'ALL', 2160);
    assert.equal(getVisibleSources(choices, null, key).length, 1);
    assert.equal(getVisibleSources(choices, key, key).length, 5);
    for (const changed of [getSourceViewKey('movie-b', 'ALL', 2160), getSourceViewKey('movie-a', 'ALL', 1080), getSourceViewKey('movie-a', 'provider-b', 2160)]) {
        assert.equal(getVisibleSources(choices, key, changed).length, 1);
    }
});

test('unknown qualities remain selectable and progressive loads update the best candidate without duplicates', () => {
    const unknown = { name: 'Unknown format', url: 'https://example.invalid/unknown' };
    const early = [unknown, movie('4K HEVC DTS')];
    const first = getSourceChoices(early, 2160);
    assert.deepEqual(first.best.map((stream) => stream.name), ['4K HEVC DTS', 'Unknown format']);
    const later = getSourceChoices([...early, movie('4K H264 AAC'), unknown], 2160);
    assert.deepEqual(later.best.map((stream) => stream.name), ['4K H264 AAC', 'Unknown format']);
    assert.equal(later.all.length, 3);
    assert.equal(getSourceChoices([{ name: 'No identity' }, { name: 'No identity' }], 1080).all.length, 2);
    const html = render({ quality: '2160', streams: [provider([movie('720p H264 AAC')]), provider([], 'Loading')] });
    assert.match(html, /sources that match your filters/);
    assert.match(html, /<article>720p H264 AAC/);
    assert.match(html, /MOBILE_ADDONS_LOADING/);
});

test('invalid saved quality uses the default, while unmanaged native mode preserves every alternative', () => {
    assert.match(render({ quality: '9999', streams: [provider([movie()])] }), /value="2160" selected=""/);
    const streams = [movie('4K HEVC DTS'), movie('4K H264 AAC'), movie('4K H264 AAC')];
    assert.equal(getSourceChoices(streams, 2160, false).all.length, 3);
    for (const options of [{ website: false, workspace: null }]) {
        const html = render({ ...options, quality: '2160', streams: [provider(streams)] });
        assert.equal((html.match(/<article>/g) || []).length, 3);
        assert.doesNotMatch(html, /More sources|estimated from source labels/);
    }
});

test('actual picker handlers repeatedly expand, collapse and change quality without stale title rows', () => {
    const streams = [provider([movie('4K H264 AAC'), movie('4K HEVC DTS'), movie('1080p H264 AAC')])];
    const view = render({ interactive: true, quality: '2160', streams });
    const toggle = (draw) => draw.elements.find((element) => element.type === 'button' && 'aria-expanded' in element.props);
    let draw = view.draw();
    assert.equal((draw.html.match(/<article>/g) || []).length, 2);
    toggle(draw).props.onClick();
    draw = view.draw();
    assert.equal(toggle(draw).props['aria-expanded'], true);
    assert.equal((draw.html.match(/<article>/g) || []).length, 3);
    toggle(draw).props.onClick();
    draw = view.draw();
    assert.equal(toggle(draw).props['aria-expanded'], false);
    toggle(draw).props.onClick();
    draw = view.draw();
    assert.equal(toggle(view.draw({ video: { id: 'b' } })).props['aria-expanded'], false);
    draw.elements.find((element) => element.type === 'select').props.onChange({ target: { value: '1080' } });
    draw = view.draw();
    assert.doesNotMatch(draw.html, /<article>4K/);
    draw.elements.find((element) => element.type === 'select').props.onChange({ target: { value: '2160' } });
    draw = view.draw();
    assert.equal(toggle(draw).props['aria-expanded'], false);
    assert.equal((draw.html.match(/<article>/g) || []).length, 2);
});

const { DEFAULT_SOURCE_FILTERS, normalizeSourceFilters, normalizeSubtitleLanguage, getDeclaredSubtitleLanguages,
    getSourcePreferenceKey, readSourceFilters, saveSourceFilters } = require('../src/routes/MetaDetails/StreamsList/streamListState');

test('subtitle language aliases normalize while missing, empty and unsupported declarations remain unknown', () => {
    for (const [input, expected] of [['eng', 'en'], ['English', 'en'], ['en-US', 'en'], ['ara', 'ar'], ['fre', 'fr'], ['fra', 'fr']]) {
        assert.equal(normalizeSubtitleLanguage(input), expected);
    }
    for (const input of [null, 42, 'unrecognized', 'multisub', 'x'.repeat(200)]) assert.equal(normalizeSubtitleLanguage(input), null);
    for (const source of [{ name: 'Arabic English SUBS' }, { subtitles: [] }, { subtitles: [{ lang: 'unrecognized' }] }]) {
        assert.deepEqual(getDeclaredSubtitleLanguages(source), []);
    }
    assert.deepEqual(getDeclaredSubtitleLanguages({ subtitles: [{ lang: 'ara' }, { lang: 'ar' }, { lang: 'eng' }] }), ['ar', 'en']);
});

test('subtitle preference only ranks by default; strict matching and unknown inclusion are explicit', () => {
    const ar = { ...movie('1080p H264 AAC Arabic'), subtitles: [{ lang: 'ara' }] };
    const en = { ...movie('1080p H264 AAC English'), subtitles: [{ lang: 'eng' }] };
    const unknown = movie('1080p H264 AAC No declaration');
    const preference = { subtitleLanguage: 'ara' };
    assert.deepEqual(getSourceChoices([en, unknown, ar], 1080, true, preference).all, [ar, unknown, en]);
    assert.deepEqual(getSourceChoices([en, unknown, ar], 1080, true, { ...preference, requireSubtitles: true }).all, [ar, unknown]);
    assert.deepEqual(getSourceChoices([en, unknown, ar], 1080, true, { ...preference, requireSubtitles: true, includeUnknownSubtitles: false }).all, [ar]);
    assert.deepEqual(getSourceChoices([en, unknown], 1080, true, { ...preference, requireSubtitles: true, includeUnknownSubtitles: false }).all, []);
});

test('exact and minimum quality never silently broaden restrictions and unknown resolution is optional', () => {
    const sources = [movie('480p'), movie('720p'), movie('1080p'), movie('4K'), movie('Unknown')];
    assert.deepEqual(getSourceChoices(sources, 2160, true, { exactQuality: true }).all.map((s) => s.name), ['4K', 'Unknown']);
    assert.deepEqual(getSourceChoices(sources, 2160, true, { exactQuality: true, includeUnknownQuality: false }).all.map((s) => s.name), ['4K']);
    assert.deepEqual(getSourceChoices(sources, 1080, true, { minQuality: 720, includeUnknownQuality: false }).all.map((s) => s.name), ['1080p', '720p']);
    assert.equal(normalizeSourceFilters({ maxQuality: 720, minQuality: 2160 }).minQuality, 720);
    assert.equal(normalizeSourceFilters({ maxQuality: 9999 }).maxQuality, 2160);
});

test('preferences are versioned, account scoped, bounded and never store source data', () => {
    const data = new Map(); const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) };
    const a = getSourcePreferenceKey('account-a'); const b = getSourcePreferenceKey('account-b');
    saveSourceFilters(storage, a, { maxQuality: 2160, subtitleLanguage: 'ara', url: 'https://secret.invalid', subtitles: ['private'] });
    assert.equal(readSourceFilters(storage, a).maxQuality, 2160);
    assert.equal(readSourceFilters(storage, a).subtitleLanguage, 'ar');
    assert.deepEqual(readSourceFilters(storage, b), DEFAULT_SOURCE_FILTERS);
    assert.doesNotMatch(data.get(a), /secret|private|url|subtitles/);
    assert.equal(getSourcePreferenceKey(null), null);
    saveSourceFilters(storage, null, { maxQuality: 2160 });
    assert.equal(data.size, 1);
    for (const value of ['not-json', '{"version":2,"maxQuality":2160}', 'x'.repeat(5000), 'null']) {
        data.set(a, value); assert.deepEqual(readSourceFilters(storage, a), DEFAULT_SOURCE_FILTERS);
    }
    const blocked = { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('blocked'); } };
    assert.deepEqual(readSourceFilters(blocked, a), DEFAULT_SOURCE_FILTERS);
    assert.doesNotThrow(() => saveSourceFilters(blocked, a, DEFAULT_SOURCE_FILTERS));
});

test('advanced control handlers filter, show a recoverable empty state, and Reset restores defaults', () => {
    const view = render({ interactive: true, streams: [provider([movie('1080p H264 AAC'), movie('720p H264 AAC')])] });
    let draw = view.draw();
    assert.match(draw.html, /<details/);
    assert.doesNotMatch(draw.html, /<details[^>]* open/);
    const select = (n) => draw.elements.filter((element) => element.type === 'select')[n];
    select(1).props.onChange({ target: { value: 'ar' } });
    draw = view.draw();
    const checks = () => draw.elements.filter((element) => element.type === 'input');
    checks()[3].props.onChange({ target: { checked: true } });
    draw = view.draw();
    checks()[4].props.onChange({ target: { checked: false } });
    draw = view.draw();
    assert.match(draw.html, /No sources match these filters/);
    assert.doesNotMatch(draw.html, /<article>/);
    draw.elements.find((element) => element.type === 'button' && element.props.className === 'reset-filters').props.onClick();
    draw = view.draw();
    assert.match(draw.html, /<article>1080p H264 AAC/);
    assert.match(draw.html, /value="2160" selected=""/);
});

test('mounted account switching does not inherit previous account quality or subtitle filters', () => {
    const a = getSourcePreferenceKey('account-a'); const b = getSourcePreferenceKey('account-b');
    const view = render({ interactive: true, workspace: { atlas: true, accountId: 'account-a' },
        storedFilters: { [a]: JSON.stringify({ version: 1, maxQuality: 2160, subtitleLanguage: 'ara' }),
            [b]: JSON.stringify({ version: 1, maxQuality: 720, subtitleLanguage: 'eng' }) },
        streams: [provider([movie('4K H264 AAC'), movie('720p H264 AAC')])] });
    assert.match(view.draw().html, /value="2160" selected=""/);
    view.switchAccount({ atlas: true, accountId: 'account-b' });
    const second = view.draw().html;
    assert.match(second, /value="720" selected=""/);
    assert.match(second, /value="en" selected=""/);
    assert.doesNotMatch(second, /<article>4K/);
    view.switchAccount({ atlas: true });
    assert.match(view.draw().html, /value="2160" selected=""/);
});

test('managed external players keep compact highest-first filters without browser codec ranking', () => {
    const streams = [movie('720p H264 AAC'), movie('4K HEVC DTS'), movie('4K H264 AAC')];
    const choices = getSourceChoices(streams, 2160, true, {}, false);
    assert.deepEqual(choices.best.map((stream) => stream.name), ['4K HEVC DTS', '720p H264 AAC']);
    assert.equal(choices.all.length, 3);
    assert.deepEqual(getSourceChoices(streams, 2160, true, { exactQuality: true, includeUnknownQuality: false }, false).best.map((stream) => stream.name), ['4K HEVC DTS']);
    const view = render({ interactive: true, quality: '2160', profile: { auth: null, settings: { playerType: 'vlc' } }, streams: [provider(streams)] });
    let draw = view.draw();
    assert.match(draw.html, /Advanced filters|Prefer subtitles/);
    assert.match(draw.html, /More sources/);
    assert.ok(draw.html.indexOf('<article>4K HEVC DTS') < draw.html.indexOf('<article>720p'));
    assert.doesNotMatch(draw.html, /estimated from source labels/);
    draw.elements.filter((element) => element.type === 'input')[1].props.onChange({ target: { checked: true } });
    draw = view.draw();
    assert.doesNotMatch(draw.html, /<article>720p/);
});

test('lowering maximum clamps an existing minimum to the new visible maximum', () => {
    const view = render({ interactive: true, quality: '2160', streams: [provider([movie('4K'), movie('1080p'), movie('720p'), movie('480p')])] });
    let draw = view.draw();
    draw.elements.filter((element) => element.type === 'select')[2].props.onChange({ target: { value: '1080' } });
    draw = view.draw();
    draw.elements.filter((element) => element.type === 'select')[0].props.onChange({ target: { value: '720' } });
    draw = view.draw();
    assert.equal(draw.elements.filter((element) => element.type === 'select')[2].props.value, 720);
    assert.match(draw.html, /<article>720p/);
    assert.doesNotMatch(draw.html, /<article>480p|<article>1080p|<article>4K/);
});


test('audio preference ranks within quality and never removes alternatives or invents stereo from AAC', () => {
    const stereo = movie('1080p H264 AAC 2.0');
    const surround = movie('1080p H264 DDP5.1');
    const unknown = movie('1080p H264');
    const aac = movie('1080p H264 AAC');
    const high = movie('4K HEVC Atmos');
    assert.deepEqual(getSourceChoices([surround, aac, stereo, unknown, high], 2160, true, { audioPreference: 'stereo' }).all,
        [high, stereo, aac, unknown, surround]);
    assert.equal(getSourceChoices([stereo, surround], 2160, true, { audioPreference: 'surround' }).best[0], surround);
    assert.equal(normalizeSourceFilters({ audioPreference: 'unknown' }).audioPreference, '');
});

test('advanced switches have visible paired indicators and disabled conditions; native reset cannot hide them', () => {
    const html = render({ streams: [provider([movie()])] });
    assert.equal((html.match(/role="switch"/g) || []).length, 5);
    assert.equal((html.match(/class="switch-track"/g) || []).length, 5);
    assert.match(html, /<input[^>]*role="switch"[^>]*disabled/);
    const styles = fs.readFileSync(path.join(root, 'styles.less'), 'utf8');
    assert.match(styles, /&:checked \+ \.switch-track/);
    assert.match(styles, /&:focus-visible \+ \.switch-track/);
    assert.match(styles, /forced-colors: active/);
});

test('source metadata stays provider-declared and distinguishes unknown subtitles from absent ones', () => {
    const { getSourceMetadata } = require('../src/routes/MetaDetails/StreamsList/streamListState');
    const source = { ...movie('4K HEVC HDR DDP5.1 Arabic'), subtitles: [] };
    assert.deepEqual(getSourceMetadata(source), { resolution: 2160, scanType: null, video: 'HEVC / H.265', audio: '5.1 surround', range: 'HDR', subtitles: [] });
    const html = render({ streams: [provider([source])] });
    assert.match(html, /Audio: 5.1 surround/);
    assert.match(html, /Subs: not listed/);
    assert.doesNotMatch(html, /Subs: Arabic/);
    assert.match(render({ streams: [provider([{ ...source, subtitles: [{ lang: 'ara' }] }])] }), /Subs: Arabic/);
});

test('exact quality does not claim lower-quality fallback and metadata filters remain visible in empty state', () => {
    const key = getSourcePreferenceKey('test-account');
    const html = render({ storedFilters: { [key]: JSON.stringify({ version: 1, maxQuality: 2160, exactQuality: true, includeUnknownQuality: false }) }, streams: [provider([movie('1080p')])] });
    assert.match(html, /No sources match/);
    assert.doesNotMatch(html, /Showing lower or unlabelled sources/);
    assert.match(html, /Reset filters/);
    assert.match(html, /Matching sources: 0/);
});

test('subtitle and audio filters cannot push a lower resolution above available 4K', () => {
    const high = movie('4K HEVC Atmos');
    const low = { ...movie('1080p H264 AAC 2.0'), subtitles: [{ lang: 'ara' }] };
    assert.deepEqual(getSourceChoices([low, high], 2160, true, { subtitleLanguage: 'ar', audioPreference: 'stereo' }).best, [high, low]);
    assert.deepEqual(getSourceChoices([high], 1080).all, []);
    assert.deepEqual(getSourceChoices([high], 9999).best, [high]);
});


test('clearing subtitle language turns off its strict filter instead of showing an inactive checked switch', () => {
    assert.equal(normalizeSourceFilters({ subtitleLanguage: '', requireSubtitles: true }).requireSubtitles, false);
    assert.equal(normalizeSourceFilters({ subtitleLanguage: 'ara', requireSubtitles: true }).requireSubtitles, true);
});

test('strict Arabic and exact 4K keep matching declarations in suggested and expanded results', () => {
    const source = (name, lang) => ({ ...movie(name), subtitles: lang ? [{ lang }] : [] });
    const matches = ['ara', 'arb-SA', 'العربية', 'عربي', 'عربى'].map((lang, index) => source(`4K Arabic ${index}`, lang));
    const lower = source('1080p Arabic', 'ara');
    const unknown = source('4K Arabic in title only');
    const english = source('4K English', 'en');
    const unlabelledQuality = source('Unknown resolution', 'ara');
    const higher = source('4320i Arabic', 'ara');
    const sources = [english, unknown, lower, ...matches, unlabelledQuality, higher];
    const filters = { subtitleLanguage: 'ar', requireSubtitles: true, includeUnknownSubtitles: false,
        exactQuality: true, includeUnknownQuality: false };
    const choices = getSourceChoices(sources, 2160, true, filters);
    assert.deepEqual(choices.best, [matches[0]]);
    assert.deepEqual(getVisibleSources(choices, 'same', 'same'), matches);
    assert.deepEqual(getSourceChoices(sources, 2160, true, { ...filters, exactQuality: false, minQuality: 1080 }).all, [...matches, lower]);
    assert.deepEqual(getSourceChoices(sources, 1080, true, { ...filters, exactQuality: false }).all, [lower]);
    assert.deepEqual(getSourceChoices([unknown, english], 2160, true, { ...filters, includeUnknownSubtitles: true }).all, [unknown]);
    assert.deepEqual(getDeclaredSubtitleLanguages(unknown), []);
});

test('quality availability excludes raw torrents and nonmatching subtitle declarations', () => {
    const key = getSourcePreferenceKey('test-account');
    const session = new Map();
    const view = render({ interactive: true, session, storedFilters: { [key]: JSON.stringify({ version: 1,
        maxQuality: 1080, subtitleLanguage: 'ar', requireSubtitles: true, includeUnknownSubtitles: false }) },
    streams: [provider([
        { ...movie('1080p Arabic'), subtitles: [{ lang: 'ar' }] },
        { ...movie('2160p English'), subtitles: [{ lang: 'en' }] },
        { name: '4K Arabic', infoHash: 'fixture', subtitles: [{ lang: 'ara' }] },
    ])] });
    assert.doesNotMatch(view.draw().html, /4K sources listed:/);
    assert.deepEqual(JSON.parse(session.get('streamio-available-qualities')).qualities, [1080]);
});

test('chooser without video metadata stores availability under the selected stream path id', () => {
    const { readSourceQualityHint } = require('../src/routes/MetaDetails/StreamsList/streamListState');
    const key = getSourcePreferenceKey('test-account');
    const session = new Map();
    const view = render({ interactive: true, session, streams: [provider([movie('720p'), movie('1080p')])] });
    const sourceVideoId = 'qa159:movie-with-no-videos';
    view.draw({ video: null, sourceVideoId });
    assert.deepEqual(readSourceQualityHint(view.window.sessionStorage, key, sourceVideoId), [720, 1080]);
    assert.deepEqual(readSourceQualityHint(view.window.sessionStorage, key, 'other'), []);
});

test('managed guide choices update a mounted chooser and survive a fresh mount without crossing accounts', () => {
    const { recoverToSources } = require('../src/routes/Player/playbackRecovery');
    const accountA = { atlas: true, accountId: 'synthetic-a' };
    const accountB = { atlas: true, accountId: 'synthetic-b' };
    const keyA = getSourcePreferenceKey(accountA.accountId);
    const keyB = getSourcePreferenceKey(accountB.accountId);
    const storedFilters = {
        [keyA]: JSON.stringify({ version: 1, maxQuality: 2160, exactQuality: true, subtitleLanguage: 'ar' }),
        [keyB]: JSON.stringify({ version: 1, maxQuality: 480, subtitleLanguage: 'en' }),
    };
    const sources = [provider([movie('4K'), movie('1080p'), movie('720p')])];
    const options = { interactive: true, workspace: accountA, streams: sources, storedFilters };
    const view = render(options);
    assert.match(view.draw().html, /<article>4K/);
    view.window.dispatchEvent(new CustomEvent('streamio:quality-change', { detail: { resolution: 1080, preferenceKey: keyB } }));
    assert.match(view.draw().html, /<article>4K/);
    recoverToSources({ managed: true, preferenceKey: keyA, localStorage: view.window.localStorage,
        notifyQuality: (detail) => view.window.dispatchEvent(new CustomEvent('streamio:quality-change', { detail })),
        onLeave: () => {}, goBack: () => {} }, 720);
    for (const current of [view, render(options)]) {
        const { html } = current.draw();
        assert.match(html, /value="720" selected=""/);
        assert.match(html, /value="ar" selected=""/);
        assert.match(html, /<article>720p/);
        assert.doesNotMatch(html, /<article>4K|<article>1080p/);
    }
    const { html } = render({ ...options, workspace: accountB }).draw();
    assert.match(html, /value="480" selected=""/);
    assert.match(html, /value="en" selected=""/);
});

// Actual component SSR, not source-text assertions.
test('Arabic rendered source states include localized status/retry controls and preserve safe actions', () => {
    const copy = require('../src/common/workspaceUiCopy').workspaceUiCopy('ar');
    for (const [streams, key] of [[[], 'noProvider'], [[provider([], 'Loading')], 'loadingSources'], [[provider('Unavailable', 'Err')], 'providerError'], [[provider([])], 'noSources'], [[provider([{ name: 'Torrent', infoHash: 'fixture' }])], 'onlyTorrent']]) {
        const html = render({ language: 'ar-SA', streams });
        assert.ok(html.includes(copy[key]), key);
        assert.match(html, /dir="rtl"/);
        if (key !== 'loadingSources') assert.ok(html.includes(copy.retrySources));
        assert.doesNotMatch(html, /Install addons|Loading your configured sources|Retry sources/);
    }
});

// unapplied, untested proposal: scan-label regression fixtures; not an execution receipt.
test('source badges retain interlaced scan labels and leave conflicting scan metadata unknown', () => {
    for (const [name, expected] of [
        ['1080i H264 AAC', '1080i'], ['1080p H264 AAC', '1080p'],
        ['2160i H264 AAC', '2160i'], ['FHD H264 AAC', '1080'],
        ['1080i 1080p H264 AAC', '1080'], ['Unlabelled H264 AAC', 'Quality unknown'],
    ]) {
        const html = render({ streams: [provider([movie(name)])] });
        assert.ok(html.includes(`class="resolution-tag">${expected}</span>`), name);
    }
});


test('4K shortcut raises a lower cap without weakening strict Arabic or audio preferences', () => {
    const key = getSourcePreferenceKey('test-account');
    const storedFilters = { [key]: JSON.stringify({ version: 1, maxQuality: 720,
        subtitleLanguage: 'ar', requireSubtitles: true, includeUnknownSubtitles: false, audioPreference: 'stereo', autoPlayEpisodes: false }) };
    const source = (name, lang) => ({ ...movie(name), subtitles: lang ? [{ lang }] : [] });
    const high = source('[TB+] 2160p H264 AAC Arabic', 'ara');
    const view = render({ interactive: true, storedFilters, streams: [provider([
        high, { ...high }, source('2160p English', 'en'), source('2160p Saudi flag 🇸🇦'),
        source('720p Arabic', 'ar'), source('Unknown resolution', 'ar'),
    ])] });
    const before = view.draw();
    assert.match(before.html, /4K sources listed: 1/);
    assert.doesNotMatch(before.html, /<article>\[TB\+\] 2160p/);
    const button = before.elements.find((element) => element.props['aria-label'] === 'Show 4K sources only');
    assert.ok(button); button.props.onClick();
    const after = view.draw();
    assert.match(after.html, /<article>\[TB\+\] 2160p/);
    assert.doesNotMatch(after.html, /<article>(?:720p|Unknown|2160p English|2160p Saudi)/);
    const saved = JSON.parse(storedFilters[key]);
    assert.equal(saved.maxQuality, 2160); assert.equal(saved.exactQuality, true); assert.equal(saved.includeUnknownQuality, false);
    assert.equal(saved.subtitleLanguage, 'ar'); assert.equal(saved.requireSubtitles, true); assert.equal(saved.includeUnknownSubtitles, false);
    assert.equal(saved.audioPreference, 'stereo'); assert.equal(saved.autoPlayEpisodes, false);
    after.elements.find((element) => element.props['aria-label'] === 'Show all qualities').props.onClick();
    assert.match(view.draw().html, /<article>720p Arabic/);
    assert.equal(JSON.parse(storedFilters[key]).requireSubtitles, true);
});

test('quality count never treats stale episode results or raw browser torrents as current 4K options', () => {
    const view = render({ interactive: true, streams: [provider([movie('4K H264 AAC')])] });
    assert.doesNotMatch(view.draw({ sourceRequestReady: false }).html, /4K sources listed:/);
    assert.match(view.draw({ sourceRequestReady: true }).html, /4K sources listed: 1/);
    assert.doesNotMatch(render({ streams: [provider([{ name: '2160p', infoHash: 'fixture' }])] }), /4K sources listed:/);
});

test('source status labels distinguish reported cache, queue, external and raw torrent without playback promises', () => {
    const { getSourceDelivery, getListed4KSources } = require('../src/routes/MetaDetails/StreamsList/streamListState');
    const rows = [
        [{ name: '[TB+] 2160p', url: 'https://example.invalid/video' }, 'deliveryCacheReported'],
        [{ name: '[TB download] 2160p', url: 'https://example.invalid/resolve' }, 'deliveryQueued'],
        [{ name: '2160p', infoHash: 'fixture' }, 'deliveryTorrent'],
        [{ name: '2160p', externalUrl: 'https://example.invalid/' }, 'deliveryExternal'],
        [movie('2160p'), 'deliveryDirect'], [{}, 'deliveryUnknown'],
    ];
    for (const [source, label] of rows) assert.equal(getSourceDelivery(source), label);
    const html = render({ streams: [provider(rows.slice(0, 2).map(([source]) => source))] });
    assert.match(html, /Cache reported/); assert.doesNotMatch(html, /4K available|Instant|Verified playback/);
    assert.equal(getListed4KSources([movie('1080p 4K remaster'), movie('4320p'), movie('2160p')]).length, 1);
});
