const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');

function load(filename, dependencies) {
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, require: dependencies }, { filename });
    return module.exports;
}
const languages = load(path.resolve(__dirname, '../src/common/languages.ts'), require);
const source = process.env.AUDIO_HOOK_SOURCE || path.resolve(__dirname, '../src/routes/Player/useAudio.ts');
const track = (id, lang) => ({ id, lang, label: id });
const plain = (value) => JSON.parse(JSON.stringify(value));
function harness({ language = 'eng', tracks = [track('en', 'eng'), track('ar', 'ara')], selectedId = 'en', savedTrack } = {}) {
    let cursor = 0;
    let pending = [];
    const slots = [], selected = [], saved = [];
    const equal = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
    const react = {
        useRef(value) { const index = cursor++; return slots[index] ||= { current: value }; },
        useCallback(fn, deps) {
            const index = cursor++;
            if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { fn, deps };
            return slots[index].fn;
        },
        useMemo(fn, deps) {
            const index = cursor++;
            if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { value: fn(), deps };
            return slots[index].value;
        },
        useEffect(fn, deps) {
            const index = cursor++;
            if (!slots[index] || !equal(slots[index].deps, deps)) {
                const previous = slots[index];
                const slot = slots[index] = { deps };
                pending.push(() => { previous?.cleanup?.(); slot.cleanup = fn(); });
            }
        },
    };
    react.useLayoutEffect = react.useEffect;
    const useAudio = load(source, (name) => {
        if (name === 'react') return react;
        if (name === 'stremio/common') return { languages };
        throw Error(name);
    }).default;
    const args = { player: { selected: { stream: {} }, streamState: { audioTrack: savedTrack } }, settings: { audioLanguage: language },
        video: { state: { stream: {}, audioTracks: tracks, selectedAudioTrackId: selectedId }, setAudioTrack: (id) => selected.push(id) },
        streamStateChanged: (state) => saved.push(plain(state)),
    };
    args.video.state.streamSelection = args.player.selected;
    return { args, selected, saved,
        render({ commit = true } = {}) {
            const previous = slots.slice(); cursor = 0; pending = [];
            const select = useAudio(args);
            if (commit) pending.forEach((fn) => fn());
            else slots.splice(0, slots.length, ...previous);
            return select;
        },
        unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
        updateVideo(state, setAudioTrack = args.video.setAudioTrack) { args.video = { state: { ...args.video.state, ...state }, setAudioTrack }; },
    };
}

for (const [language, variants, generic] of [
    ['zht', ['zh-Hant-TW', 'ZH_hant_HK', 'zh-Hant-TW-x-private', 'zh-Hant-u-nu-hanidec'], 'zho'],
    ['zhe', ['zh-Hans-CN', 'zh-Hans-TW', 'zh-Hans-CN-u-nu-hanidec'], 'zho'],
    ['pob', ['pt-Latn-BR', 'pt-BR-x-private', 'PT_latn_BR_u_nu_latn'], 'por'],
    ['spl', ['es-Latn-419', 'es-419-x-private'], 'spa'],
    ['ara', ['ar-Arab-SA', 'AR_Arab_SA', 'ar-SA-u-nu-arab'], 'eng'],
    ['eng', ['en-Latn-GB', 'eng-US', 'en-GB-x-private'], 'ara'],
]) {
    for (const variant of variants) test(`multi-subtag ${variant} selects and persists ${language}`, () => {
        const h = harness({ language, tracks: [track('generic', generic), track('specific', variant)], selectedId: 'generic' });
        const select = h.render();
        assert.deepEqual(h.selected, ['specific']);
        select('specific');
        assert.deepEqual(h.saved, [{ audioTrack: { id: 'specific', language } }]);
    });
}

test('ISO bibliographic/terminologic aliases and case variants remain compatible', () => {
    for (const [preferred, lang] of [['fre', 'fra'], ['ger', 'deu'], ['ENG', 'en'], ['ARA', 'ar'], ['pob', 'pb'], ['zht', 'zht']]) {
        const h = harness({ language: preferred, tracks: [track('match', lang)], selectedId: null });
        h.render(); assert.deepEqual(h.selected, ['match']);
    }
});

test('invalid, unknown, undetermined and absent preferences preserve the backend default', () => {
    for (const language of [null, undefined, '', ' ', 'und', 'mul', 'qxy-ZZ', 'ar-a', 'en--US', 'zh-Hant-', 'zh-Hant-TW-x', 'not a language']) {
        const h = harness({ language: language === undefined ? null : language });
        h.render(); assert.deepEqual(h.selected, []); assert.deepEqual(h.saved, []);
    }
});

test('unmatched valid preferences do not force an unrelated or unknown track', () => {
    const h = harness({ language: 'fra', tracks: [track('default', 'und'), track('arabic', 'ar-SA')], selectedId: 'default' });
    h.render(); assert.deepEqual(h.selected, []);
});

test('multiple matching tracks retain the backend selection rather than selecting the first', () => {
    const h = harness({ language: 'ara', tracks: [track('first', 'ar'), track('selected', 'ar-SA')], selectedId: 'selected' });
    h.render(); assert.deepEqual(h.selected, ['selected']);
    h.updateVideo({ audioTracks: [track('new-first', 'ar-EG'), ...h.args.video.state.audioTracks] });
    h.render(); assert.deepEqual(h.selected, ['selected']);
});

test('saved ID wins among matching tracks, but a reused ID with the wrong language cannot win', () => {
    const h = harness({ language: 'eng', savedTrack: { id: 'saved', language: 'ara' },
        tracks: [track('selected', 'ar-SA'), track('saved', 'ara')], selectedId: 'selected' });
    h.render(); assert.deepEqual(h.selected, ['saved']);
    h.updateVideo({ stream: {}, audioTracks: [track('saved', 'en-US'), track('moved', 'ar-EG')], selectedAudioTrackId: 'saved' });
    h.render(); assert.deepEqual(h.selected, ['saved', 'moved']);
});

test('missing saved language falls back to global preference; legacy ID-only state is retained', () => {
    const h = harness({ language: 'ara', savedTrack: { id: 'missing', language: 'fra' } });
    h.render(); assert.deepEqual(h.selected, ['ar']);
    h.args.player.streamState = { audioTrack: { id: 'en' } };
    h.render(); assert.deepEqual(h.selected, ['ar', 'en']);
});

test('empty and delayed track lists wait, then apply the saved language once', () => {
    const h = harness({ language: 'ara', tracks: [], selectedId: null });
    h.render(); assert.deepEqual(h.selected, []);
    h.updateVideo({ audioTracks: [track('en', 'en-US'), track('ar', 'ar-SA')], selectedAudioTrackId: 'en' });
    h.render(); h.render(); assert.deepEqual(h.selected, ['ar']);
    h.updateVideo({ selectedAudioTrackId: 'ar' }); h.render(); assert.deepEqual(h.selected, ['ar']);
});

test('manual regional selection persists through new IDs, track ordering, and new video objects', () => {
    const h = harness({ tracks: [track('en', 'en'), track('traditional', 'zh-Hant-TW')] });
    h.render()('traditional');
    h.args.player.streamState = h.saved[0];
    h.updateVideo({ stream: {}, audioTracks: [track('simplified', 'zh-Hans-CN'), track('new', 'zh-Hant-HK')], selectedAudioTrackId: 'simplified' });
    h.render(); assert.equal(h.selected.at(-1), 'new');
    assert.deepEqual(h.saved, [{ audioTrack: { id: 'traditional', language: 'zht' } }]);
});

test('manual unknown-language choice persists only its ID and locks until source change', () => {
    const h = harness({ tracks: [track('en', 'en'), track('unknown', 'und')] });
    h.render()('unknown'); assert.deepEqual(h.saved, [{ audioTrack: { id: 'unknown' } }]);
    h.args.settings = { audioLanguage: 'ara' };
    h.updateVideo({ audioTracks: [...h.args.video.state.audioTracks, track('ar', 'ar-SA')] });
    h.render(); assert.deepEqual(h.selected, ['en', 'unknown']);
    h.updateVideo({ stream: {} }); h.render(); assert.equal(h.selected.at(-1), 'ar');
});

test('retained callback uses the latest tracks and setter within the same source', () => {
    const h = harness(); const select = h.render(); const latest = [];
    h.updateVideo({ audioTracks: [track('new', 'ar-SA')] }, (id) => latest.push(id)); h.render();
    select('ar'); assert.deepEqual(h.saved, []);
    select('new'); assert.deepEqual(latest, ['new']); assert.equal(h.saved[0].audioTrack.language, 'ara');
});

test('callback from a previous source cannot select a reused ID or persist into the new source', () => {
    const h = harness(); const staleSelect = h.render();
    h.updateVideo({ stream: {}, audioTracks: [track('en', 'fra'), track('ar', 'ara')] });
    const currentSelect = h.render(); h.selected.length = 0;
    staleSelect('en'); assert.deepEqual(h.selected, []); assert.deepEqual(h.saved, []);
    currentSelect('ar'); assert.deepEqual(h.selected, ['ar']); assert.equal(h.saved[0].audioTrack.language, 'ara');
});

test('unloaded source rejects retained and current callbacks even while old tracks remain', () => {
    const h = harness(); const staleSelect = h.render();
    h.updateVideo({ stream: null }); const unloadedSelect = h.render(); h.selected.length = 0;
    staleSelect('ar'); unloadedSelect('ar'); assert.deepEqual(h.selected, []); assert.deepEqual(h.saved, []);
});

test('returning to the same stream object still invalidates an earlier playback session callback', () => {
    const h = harness(); const originalStream = h.args.video.state.stream; const staleSelect = h.render();
    h.updateVideo({ stream: null }); h.render();
    h.updateVideo({ stream: originalStream }); const currentSelect = h.render(); h.selected.length = 0;
    staleSelect('ar'); assert.deepEqual(h.selected, []); assert.deepEqual(h.saved, []);
    currentSelect('ar'); assert.deepEqual(h.selected, ['ar']);
});

test('retained same-source callback uses current persistence handler instead of a stale state merge', () => {
    const h = harness(); const select = h.render(); const latest = [];
    h.args.streamStateChanged = (state) => latest.push(plain(state)); h.render();
    select('ar'); assert.deepEqual(h.saved, []); assert.deepEqual(latest, [{ audioTrack: { id: 'ar', language: 'ara' } }]);
});


test('an aborted source render preserves the committed callback, controller and manual lock', () => {
    const h = harness({ language: 'ara' }); const committedSelect = h.render(); committedSelect('en');
    const committedVideo = h.args.video; const committedSave = h.args.streamStateChanged;
    const speculativeSelected = [], speculativeSaved = [];
    h.updateVideo({ stream: {} }, (id) => speculativeSelected.push(id));
    h.args.streamStateChanged = (state) => speculativeSaved.push(state);
    const speculativeSelect = h.render({ commit: false }); h.selected.length = 0; h.saved.length = 0;
    committedSelect('en'); speculativeSelect('ar');
    assert.deepEqual(h.selected, ['en']); assert.equal(h.saved[0].audioTrack.language, 'eng');
    assert.deepEqual(speculativeSelected, []); assert.deepEqual(speculativeSaved, []);
    h.args.video = committedVideo; h.args.streamStateChanged = committedSave; h.render();
    h.updateVideo({ audioTracks: [...committedVideo.state.audioTracks] }); h.selected.length = 0;
    h.render(); assert.deepEqual(h.selected, []);
});

test('an aborted same-source render cannot publish a speculative setter or persistence handler', () => {
    const h = harness(); const committedSelect = h.render();
    const speculativeSelected = [], speculativeSaved = [];
    h.updateVideo({}, (id) => speculativeSelected.push(id));
    h.args.streamStateChanged = (state) => speculativeSaved.push(state);
    h.render({ commit: false }); h.selected.length = 0;
    committedSelect('ar'); assert.deepEqual(h.selected, ['ar']); assert.equal(h.saved[0].audioTrack.language, 'ara');
    assert.deepEqual(speculativeSelected, []); assert.deepEqual(speculativeSaved, []);
});

test('unmount invalidates retained callbacks without selecting or saving', () => {
    const h = harness(); const retainedSelect = h.render(); h.selected.length = 0;
    h.unmount(); retainedSelect('ar'); assert.deepEqual(h.selected, []); assert.deepEqual(h.saved, []);
});
