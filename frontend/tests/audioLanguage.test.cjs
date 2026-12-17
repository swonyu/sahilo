const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');

function load(relative, dependencies) {
    const filename = path.resolve(__dirname, '../src/', relative);
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, require: dependencies }, { filename });
    return module.exports;
}
const languages = load('common/languages.ts', require);
const english = { id: 'en', lang: 'en-US', label: 'English' };
const arabic = { id: 'ar', lang: 'ar-SA', label: 'Arabic' };
function harness(settings = { audioLanguage: 'eng' }) {
    let cursor = 0, pending = [];
    const slots = [], selected = [], saved = [];
    const react = {
        useRef(value) { const index = cursor++; if (!(index in slots)) slots[index] = { current: value }; return slots[index]; },
        useCallback(fn) { return fn; },
        useMemo(fn, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) slots[index] = { value: fn(), deps };
            return slots[index].value;
        },
        useEffect(fn, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => value !== slots[index][i])) { slots[index] = deps; pending.push(fn); }
        },
    };
    react.useLayoutEffect = react.useEffect;
    const useAudio = load('routes/Player/useAudio.ts', (name) => {
        if (name === 'react') return react;
        if (name === 'stremio/common') return { languages };
        throw Error(name);
    }).default;
    const args = { player: { selected: { stream: {} }, streamState: {} }, settings,
        video: { state: { stream: {}, audioTracks: [english, arabic], selectedAudioTrackId: 'en' }, setAudioTrack: (id) => selected.push(id) },
        streamStateChanged: (state) => saved.push(JSON.parse(JSON.stringify(state))),
    };
    args.video.state.streamSelection = args.player.selected;
    return { args, selected, saved, render() { cursor = 0; pending = []; const choose = useAudio(args); pending.forEach((effect) => effect()); return choose; } };
}

test('Arabic preference recognizes a regional track language', () => {
    const h = harness({ audioLanguage: 'ara' }); h.render();
    assert.deepEqual(h.selected, ['ar']);
});

test('English preference recognizes en-GB and case/underscore variants', () => {
    for (const lang of ['en-GB', 'EN-gb', 'en_GB']) {
        const h = harness(); h.args.video.state.audioTracks = [arabic, { ...english, lang }];
        h.args.video.state.selectedAudioTrackId = 'ar'; h.render();
        assert.deepEqual(h.selected, ['en']);
    }
});

test('saved language wins when track IDs move and the global language differs', () => {
    const h = harness(); h.args.player.streamState.audioTrack = { id: 'old-ar-id', language: 'ara' };
    h.render(); assert.deepEqual(h.selected, ['ar']);
});

test('manual regional-language selection saves language and survives a later stream', () => {
    const h = harness(); const choose = h.render(); h.selected.length = 0;
    choose('ar'); assert.deepEqual(h.saved, [{ audioTrack: { id: 'ar', language: 'ara' } }]);
    h.args.player.streamState = h.saved[0];
    h.args.video.state.stream = {};
    h.args.video.state.audioTracks = [{ ...english, id: 'new-en' }, { ...arabic, id: 'new-ar' }];
    h.args.video.state.selectedAudioTrackId = 'new-en'; h.render();
    assert.deepEqual(h.selected, ['ar', 'new-ar']);
});

test('manual selection remains locked until the stream changes', () => {
    const h = harness({ audioLanguage: 'ara' }); const choose = h.render();
    choose('en'); h.selected.length = 0; h.args.video.state.audioTracks = [english, { ...arabic }]; h.render();
    assert.deepEqual(h.selected, []);
    h.args.video.state.stream = {}; h.render(); assert.deepEqual(h.selected, ['ar']);
});

test('unknown or malformed language metadata does not choose an unrelated track', () => {
    for (const language of ['qxy-ZZ', 'not a language', 'https://example.invalid/en', 'ar-a', 'ar-x', 'en-', null]) {
        const h = harness({ audioLanguage: language }); h.render(); assert.deepEqual(h.selected, []);
    }
});

test('case variants preserve known regional/script mappings before generic language fallback', () => {
    for (const [variant, specific, generic] of [['pt-BR', 'pob', 'por'], ['PT-br', 'pob', 'por'], ['pt_BR', 'pob', 'por'], ['zh-Hant', 'zht', 'zho'], ['zh-hant', 'zht', 'zho']]) {
        const h = harness({ audioLanguage: specific });
        h.args.video.state.audioTracks = [{ id: 'generic', lang: generic }, { id: 'specific', lang: variant }];
        h.args.video.state.selectedAudioTrackId = 'generic';
        const choose = h.render(); assert.deepEqual(h.selected, ['specific']);
        choose('specific'); assert.equal(h.saved[0].audioTrack.language, specific);
    }
});

test('exact existing ISO language matching remains supported', () => {
    const h = harness({ audioLanguage: 'eng' }); h.render(); assert.deepEqual(h.selected, ['en']);
    const choose = h.render(); choose('missing'); assert.deepEqual(h.saved, []);
});

test('extended tags preserve registered script and regional mappings for global and saved preferences', () => {
    for (const [variant, specific, generic] of [
        ['zh-Hant-TW', 'zht', 'zho'], ['ZH_hant_tw', 'zht', 'zho'],
        ['pt-BR-x-audio', 'pob', 'por'], ['PT_br_x_audio', 'pob', 'por'],
        ['zh-Hant-TW-u-nu-hanidec', 'zht', 'zho'],
    ]) {
        for (const preference of ['global', 'saved']) {
            const h = harness({ audioLanguage: preference === 'global' ? variant : 'eng' });
            if (preference === 'saved') h.args.player.streamState.audioTrack = { id: 'old', language: variant };
            h.args.video.state.audioTracks = [{ id: 'generic', lang: generic }, { id: 'specific', lang: specific }];
            h.args.video.state.selectedAudioTrackId = 'generic';
            h.render(); assert.deepEqual(h.selected, ['specific'], `${preference}: ${variant}`);
        }
    }
});

test('manual extended-tag selection saves the most specific known language and restores changed IDs', () => {
    for (const [variant, specific, generic] of [['zh-Hant-TW', 'zht', 'zho'], ['pt-BR-x-audio', 'pob', 'por']]) {
        const h = harness({ audioLanguage: generic });
        h.args.video.state.audioTracks = [{ id: 'generic', lang: generic }, { id: 'specific', lang: variant }];
        h.args.video.state.selectedAudioTrackId = 'generic';
        const choose = h.render();
        choose('specific'); assert.equal(h.saved[0].audioTrack.language, specific);
        h.args.player.streamState = h.saved[0];
        h.args.video.state.stream = {};
        h.args.video.state.audioTracks = [{ id: 'generic', lang: generic }, { id: 'new-specific', lang: specific }];
        h.selected.length = 0;
        h.render(); assert.deepEqual(h.selected, ['new-specific']);
    }
});
