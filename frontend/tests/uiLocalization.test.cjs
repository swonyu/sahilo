// Streamio UI localization additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { workspaceUiCopy, localizeUiMessage } = require('../src/common/workspaceUiCopy');
const { ERRORS, PHASE_TEXT, rateLimitMessage } = require('../src/App/assistantSession');
const { voteErrorMessage } = require('../src/App/votePolicy');
const { noticeCopy } = require('../src/App/recoveryNoticePolicy');
const { getPlaybackRecovery } = require('../src/routes/Player/playbackRecovery');
const { getStreamListState } = require('../src/routes/MetaDetails/StreamsList/streamListState');
const en = workspaceUiCopy('en'), ar = workspaceUiCopy('ar');
const arabic = /[\u0600-\u06ff]/;

test('scoped English/Arabic keys and function signatures have parity with English fallback', () => {
    assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
    for (const key of Object.keys(en)) {
        assert.equal(typeof en[key], typeof ar[key], key);
        if (typeof en[key] === 'function') assert.equal(en[key].length, ar[key].length, key);
        const value = typeof ar[key] === 'function' ? ar[key]('Synthetic', 'Artist', 7) : ar[key];
        if (key !== 'direction') assert.match(value, arabic, key);
    }
    assert.equal(ar.direction, 'rtl'); assert.equal(en.direction, 'ltr');
    for (const language of ['ar', 'ar-SA', 'AR-eg', 'ar_SA']) assert.equal(workspaceUiCopy(language), ar);
    for (const language of [undefined, '', 'en-US', 'fr', 'aramaic']) assert.equal(workspaceUiCopy(language), en);
});

test('existing assistant controller messages including rate limits remain exact in English and translate in Arabic', () => {
    for (const message of [...Object.values(ERRORS), ...Object.values(PHASE_TEXT).filter(Boolean), rateLimitMessage(), rateLimitMessage('1'), rateLimitMessage('121')]) {
        assert.equal(localizeUiMessage(message, 'en'), message);
        assert.match(localizeUiMessage(message, 'ar-SA'), arabic, message);
    }
    assert.match(localizeUiMessage(rateLimitMessage('121'), 'ar'), /3/);
    for (const message of [undefined, '', 'Unknown provider message', 'Fixture title']) assert.equal(localizeUiMessage(message, 'ar'), message);
});

test('known vote failures, source failures and playback recovery translate without changing controller results', () => {
    for (const args of [[401], [403], [400, 'poll_closed'], [409, 'poll_changed'], [0], [500]]) {
        const message = voteErrorMessage(...args);
        assert.equal(localizeUiMessage(message, 'en'), message); assert.match(localizeUiMessage(message, 'ar'), arabic);
    }
    const fixture = type => ({ content: { type, content: 'Unavailable' } });
    for (const state of [
        { providers: [], streams: [], playableStreams: [], visibleCount: 0 },
        { providers: [fixture('Err')], streams: [], playableStreams: [], visibleCount: 0 },
        { providers: [fixture('Ready')], streams: [], playableStreams: [{}], visibleCount: 0 },
        { providers: [fixture('Ready')], streams: [{}], playableStreams: [], visibleCount: 0 },
        { providers: [fixture('Ready'), fixture('Err')], streams: [], playableStreams: [], visibleCount: 0 },
        { providers: [fixture('Ready')], streams: [], playableStreams: [], visibleCount: 0 },
    ]) {
        const message = getStreamListState(state).message;
        assert.equal(localizeUiMessage(message, 'en'), message); assert.match(localizeUiMessage(message, 'ar'), arabic);
    }
    const recovery = getPlaybackRecovery(2160);
    assert.equal(recovery.lowerQuality, 1080); assert.match(localizeUiMessage(recovery.message, 'ar'), arabic);
});

test('recovery copy composes every service state in each language and verified accounts remain silent', () => {
    assert.equal(noticeCopy(null, 'ar'), null); assert.equal(noticeCopy({ verified: true }, 'ar'), null);
    for (const pendingVerification of [false, true]) for (const service of ['configured', 'disabled', 'unavailable', 'unknown', undefined]) {
        const state = { verified: false, pendingVerification, service };
        assert.match(noticeCopy(state), /Email/);
        assert.match(noticeCopy(state, 'ar'), arabic);
        assert.doesNotMatch(noticeCopy(state, 'ar'), /Email|delivery|verification/);
        assert.equal(noticeCopy(state, 'en'), noticeCopy(state));
    }
});

test('translated dynamic labels retain untrusted content and numeric values as plain strings', () => {
    const title = '<img src=x> Synthetic';
    assert.ok(ar.openNominee(title, 'Artist').includes(title));
    assert.ok(ar.voteNominee(title, 'Artist').includes('Artist'));
    assert.ok(ar.recoveryTitle(title).includes(title));
    assert.match(ar.episodeLabel(2, 7), /2.*7/);
    assert.match(ar.findQuality(2160), /2160p/);
    assert.match(ar.audioTrack('AAC · العربية'), /AAC/);
    assert.match(ar.decoded('1920 × 1080'), /1920 × 1080/);
});
