const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../src/common/episodeAutoplay');
const { normalizeSourceFilters, getDeclaredSubtitleLanguages } = require('../src/routes/MetaDetails/StreamsList/streamListState');
const filters = normalizeSourceFilters({});
const browser = { h264: true, aac: true, hevc: false, av1: false, ac3: false, eac3: false };
const source = (id, name = '[TB+] Torrentio 1080p H.264 AAC2.0', extra = {}) => ({
    name, url: `https://fixture.invalid/${id}`, deepLinks: { player: `#/player/${id}` }, ...extra,
});

test('episode intent is explicit and excludes live TV, upcoming releases and non-episodes', () => {
    assert.deepEqual(policy.episodePlaybackState({ id: 'episode', season: 1, episode: 7 }), { streamioEpisodeAutoplay: { id: 'episode' } });
    for (const extra of [{ isEpg: true }, { upcoming: true }, { season: null }, { episode: undefined }, { id: null }]) {
        assert.equal(policy.episodePlaybackState({ id: 'episode', season: 1, episode: 7, ...extra }), undefined);
    }
});
test('the photographed Arabic flag source wins over an unlabelled higher quality; flags never become subtitles', () => {
    const photographed = source('arabic', '[TB+] Torrentio 1080p', { description: '100 Days of Deception S01E07 1080p NF WEB-DL AAC2.0 H.264 DUAL-BiOMA\n50 2.34 GB EXT\nDual Audio / 🇬🇧 / 🇯🇵 / 🇸🇦 / 🇲🇾' });
    const other = source('other', '[TB+] Torrentio 2160p H264 AAC2.0');
    assert.equal(policy.selectAutomaticSource([other, photographed], filters, browser), photographed);
    assert.deepEqual(getDeclaredSubtitleLanguages(photographed), []);
    const strict = normalizeSourceFilters({ subtitleLanguage: 'ar', requireSubtitles: true, includeUnknownSubtitles: false });
    assert.equal(policy.selectAutomaticSource([photographed], strict, browser), null);
});
test('declared Arabic subtitles outrank generic flags; the highest compatible resolution wins in each language tier', () => {
    const flag4k = source('flag', '2160p H264 AAC 🇸🇦');
    const ar1080 = source('1080', undefined, { subtitles: [{ lang: 'ara' }] });
    const ar4k = source('4k', '2160p H264 AAC', { subtitles: [{ lang: 'ar-SA' }] });
    assert.equal(policy.selectAutomaticSource([flag4k, ar1080, ar4k], filters, browser), ar4k);
    assert.equal(policy.selectAutomaticSource([flag4k, ar1080, ar4k], normalizeSourceFilters({ maxQuality: 1080 }), browser), ar1080);
});
test('explicit language and strict quality settings take precedence over the default Arabic preference', () => {
    const ar = source('arabic', '1080p H264 AAC 🇸🇦'), en = source('english', '720p H264 AAC', { subtitles: [{ lang: 'eng' }] });
    assert.equal(policy.selectAutomaticSource([ar, en], normalizeSourceFilters({ subtitleLanguage: 'en' }), browser), en);
    assert.equal(policy.selectAutomaticSource([ar, en], normalizeSourceFilters({ maxQuality: 2160, exactQuality: true }), browser), null);
    assert.equal(policy.selectAutomaticSource([source('unknown', 'H264 AAC')], normalizeSourceFilters({ includeUnknownQuality: false }), browser), null);
});
test('browser codec hints prevent unsupported HEVC, HDR and surround auto-starts without removing manual alternatives', () => {
    const safe = source('safe', '1080p H264 AAC 🇸🇦');
    for (const bad of ['2160p HEVC AAC', '2160p AV1 AAC', '2160p H264 DTS-HD', '2160p H264 DTS5.1', '2160p H264 TrueHD7.1', '2160p H264 DDP5.1', '2160p H264 AC3', '2160p H264 HDR AAC', '2160p H264 DV AAC', '8K H264 AAC']) {
        assert.equal(policy.selectAutomaticSource([source('bad', `${bad} 🇸🇦`), safe], filters, browser), safe, bad);
    }
    const hevc = source('hevc', '2160p HEVC AAC 🇸🇦');
    assert.equal(policy.selectAutomaticSource([safe, hevc], filters, { ...browser, hevc: true }), hevc);
});
test('uncached, raw torrents, queue placeholders, external apps and unsafe routes never auto-start', () => {
    for (const candidate of [source('a', '[TB] Torrentio 2160p'), source('a', '[TB download] Torrentio 1080p'),
        source('a', 'Uncached 1080p'), source('a', 'Downloading 1080p'), source('a', undefined, { url: undefined, infoHash: 'hash' }),
        source('a', undefined, { externalUrl: 'https://fixture.invalid' }), source('a', undefined, { url: 'javascript:alert(1)' }),
        source('a', undefined, { url: 'https://user:pass@fixture.invalid' }), source('a', undefined, { deepLinks: { player: '//fixture.invalid' } }),
        source('a', undefined, { deepLinks: { player: '#/player/bad\nroute' } }), source('a', '1080p H264 AAC', { url: 'https://torrentio.strem.fun/resolve/fixture' })]) {
        assert.equal(policy.isReadyAutomaticSource(candidate), false);
    }
    assert.equal(policy.isReadyAutomaticSource(source('cached')), true);
});
test('a third-party URL from Torrentio still needs a cached marker for episode autoplay', () => {
    const unmarked = source('direct', '1080p H264 AAC', { addonName: 'Torrentio' });
    assert.equal(policy.isReadyAutomaticSource(unmarked), false);
    assert.equal(policy.isReadyAutomaticSource(source('direct', 'Torrentio 1080p')), false);
    assert.equal(policy.isReadyAutomaticSource({ ...unmarked, name: '[TB+] 1080p' }), true);
    assert.equal(policy.isReadyAutomaticSource({ ...unmarked, addonName: 'Public Domain Movies' }), true);
});

test('capability probe accepts only browser responses and handles absent/throwing media support', () => {
    assert.equal(policy.getBrowserPlaybackCapabilities({ canPlayType: () => 'probably' }).hevc, true);
    assert.equal(policy.getBrowserPlaybackCapabilities({ canPlayType: () => '' }).hevc, false);
    assert.equal(policy.getBrowserPlaybackCapabilities({ canPlayType: () => { throw Error('unsupported'); } }).aac, false);
    assert.equal(policy.getBrowserPlaybackCapabilities(null).h264, false);
});
function clockHarness() {
    let time = 0, next = 0; const pending = new Map(), selected = [], status = [], callbacks = [];
    const controller = policy.createEpisodeAutoplay({ now: () => time,
        schedule: (fn, ms) => { const id = ++next; pending.set(id, { fn, at: time + ms }); callbacks.push(fn); return id; },
        clear: id => pending.delete(id), onSelect: stream => selected.push(stream), onStatus: state => status.push(state) });
    const update = (options = {}) => controller.update({ streams: [source('ready')], filters, capabilities: browser, initialized: true, loading: false, ...options });
    const advance = ms => { time += ms; for (const [id, timer] of pending) if (timer.at <= time) { pending.delete(id); timer.fn(); } };
    return { controller, update, advance, selected, status, callbacks };
}
test('waits for providers then selects once; late better sources cannot replace active playback', () => {
    const h = clockHarness(); h.update({ loading: true }); h.advance(4000); assert.equal(h.selected.length, 0);
    h.update(); h.advance(350); assert.equal(h.selected.length, 1);
    h.update({ streams: [source('later', '2160p H264 AAC 🇸🇦')] }); h.advance(9000); assert.equal(h.selected.length, 1);
});
test('provider updates cannot extend the eight-second deadline and stalled providers fall back to ready results', () => {
    const h = clockHarness(); h.update({ loading: true }); h.advance(7000); h.update({ loading: true }); h.advance(1000);
    assert.equal(h.selected.length, 1);
    const empty = clockHarness(); empty.update({ initialized: false, streams: [] }); empty.advance(8000);
    assert.equal(empty.selected.length, 0); assert.equal(empty.status.at(-1), 'manual');
});
test('manual interaction, navigation and account changes cancel all pending callbacks', () => {
    for (const method of ['cancel', 'dispose']) {
        const h = clockHarness(); h.update(); h.controller[method](); h.advance(9000);
        h.callbacks.forEach(fn => fn()); h.update(); assert.equal(h.selected.length, 0);
    }
});
test('automatic 4K approval is bound to the exact route, episode, account and chosen cap', () => {
    const state = { streamioAutomaticSource: { path: '/player/current', id: 'episode', account: 'account', maxQuality: 2160 } };
    const approve = (overrides = []) => policy.automaticPlaybackApproval(state, ...(['/player/current', 'episode', 'account', { resolution: 2160 }].map((value, i) => overrides[i] ?? value)));
    assert.equal(approve(), true); assert.equal(approve(['/player/other']), false); assert.equal(approve([undefined, 'other']), false);
    assert.equal(approve([undefined, undefined, 'other']), false); assert.equal(approve([undefined, undefined, undefined, { resolution: 4320 }]), false);
    state.streamioAutomaticSource.maxQuality = 1080; assert.equal(approve(), false);
    assert.equal(policy.automaticPlaybackApproval(null, '/player/current', 'episode', 'account', { resolution: 2160 }), false);
});
test('automatic episode preference is account filter data and survives normalization', () => {
    assert.equal(filters.autoPlayEpisodes, true); assert.equal(normalizeSourceFilters({ autoPlayEpisodes: false }).autoPlayEpisodes, false);
});


test('plain HTTP is restricted to a development app and media on the same loopback host', () => {
    const local = source('local', undefined, { url: 'http://127.0.0.1:18164/clock.mp4' });
    assert.equal(policy.isReadyAutomaticSource(local, 'http://127.0.0.1:18163'), true);
    assert.equal(policy.isReadyAutomaticSource(local, 'https://sahilo.example'), false);
    assert.equal(policy.isReadyAutomaticSource(local), false);
    assert.equal(policy.isReadyAutomaticSource(source('lan', undefined, { url:'http://192.168.0.1/clock.mp4' }), 'http://127.0.0.1:18163'), false);
});
