const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness, frames, plain, tick, NAMESPACE } = require('./helpers/chromecastHarness.cjs');

// These are CHARACTERIZATION tests, not desired ownership invariants.
// They deliberately record limitations of the existing custom receiver protocol.
for (const event of ['propValue', 'propChanged']) {
    test(`${event}: a delayed A event after load B is forwarded and labelled with requested B`, async () => {
        const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
        const a = { stream: { url: 'https://fixture.invalid/A' } }, b = { stream: { url: 'https://fixture.invalid/B' } };
        h.load(a); h.emit(session, event, ['stream', a.stream]); h.flush();
        h.load(b); h.emit(session, event, ['stream', b.stream]); h.flush();
        h.emit(session, event, ['stream', a.stream]);
        const stale = h.flush();
        assert.deepEqual(plain(stale.stream), a.stream);
        assert.equal(stale.streamSelection, b, 'Current request label is not remote event provenance');
        assert.equal(h.delivered.at(-1).event, event);
        h.cleanup();
    });
}

test('A → B → A, identical URLs and reused subtitle IDs cannot distinguish old playback', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const a1 = { stream: { url: 'https://fixture.invalid/same' } };
    const b = { stream: { url: 'https://fixture.invalid/B' } };
    const a2 = { stream: { url: 'https://fixture.invalid/same' } };
    h.load(a1); h.load(b); h.load(a2);
    h.emit(session, 'propChanged', ['stream', a1.stream]);
    h.emit(session, 'propChanged', ['extraSubtitlesTracks', [{ id: 'reused', lang: 'ara' }]]);
    assert.equal(h.flush().streamSelection, a2);
    h.emit(session, 'extraSubtitlesTrackLoaded', [{ id: 'reused', lang: 'ara' }]);
    assert.deepEqual(h.delivered.at(-1), { event: 'extraSubtitlesTrackLoaded', args: [{ id: 'reused', lang: 'ara' }] });
    assert.equal(session.sent.filter(({ message }) => JSON.parse(message.chunk).commandName === 'load').length, 3);
    h.cleanup();
});

test('reordered chunks assemble by index, while complete messages publish in completion order', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const a = { event: 'propChanged', args: ['stream', { url: 'A' }] };
    const b = { event: 'propValue', args: ['stream', { url: 'B' }] };
    const chunksA = frames(a, 'A', 3), chunksB = frames(b, 'B', 2);
    session.receive(chunksA[2]); session.receive(chunksA[0]);
    assert.equal(h.received.length, 0, 'Incomplete messages are not published');
    session.receive(chunksB[1]); session.receive(chunksB[0]);
    session.receive(chunksA[1]);
    assert.deepEqual(h.received, [b, a]);
    h.cleanup();
});

test('a late null after a newer stream clears it; late non-null after unload has no request owner', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const b = { stream: { url: 'https://fixture.invalid/B' } };
    h.load(b); h.emit(session, 'propChanged', ['stream', b.stream]); h.flush();
    h.emit(session, 'propValue', ['stream', null]);
    assert.equal(h.flush().stream, null); assert.equal(h.flush().streamSelection, null);
    h.controller.unload(); h.emit(session, 'propChanged', ['stream', b.stream]);
    assert.deepEqual(plain(h.flush().stream), b.stream); assert.equal(h.flush().streamSelection, null);
    h.cleanup();
});

test('track-loaded events are forwarded before stream publication and facade drops extra provenance arguments', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    h.load({ stream: { url: 'https://fixture.invalid/A' } });
    for (const event of ['subtitlesTrackLoaded', 'audioTrackLoaded', 'extraSubtitlesTrackLoaded']) {
        h.emit(session, event, [{ id: 'same' }, { syntheticRequest: 'A' }]);
        assert.deepEqual(h.delivered.at(-1), { event, args: [{ id: 'same' }] });
        assert.equal(h.flush().stream, null);
    }
    h.emit(session, 'propChanged', ['stream', { url: 'A' }, { syntheticRequest: 'A' }]);
    assert.equal(h.delivered.at(-1).args.length, 2);
    h.cleanup();
});

test('loaded property before stream publication is not a correlated load acknowledgement', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const a = { stream: { url: 'https://fixture.invalid/A' } }, b = { stream: { url: 'https://fixture.invalid/B' } };
    h.load(a); h.load(b);
    h.emit(session, 'propChanged', ['loaded', true]);
    assert.equal(h.flush().loaded, true); assert.equal(h.flush().stream, null); assert.equal(h.flush().streamSelection, null);
    h.emit(session, 'propValue', ['stream', a.stream]);
    assert.deepEqual(plain(h.flush().stream), a.stream); assert.equal(h.flush().streamSelection, b);
    h.cleanup();
});

test('send success settles transmission without stream/loaded acknowledgement; send rejection does not roll back remote events', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session); session.deferSends = true;
    h.load({ stream: { url: 'https://fixture.invalid/A' } });
    session.sent[0].resolve(); await tick();
    assert.equal(h.flush().stream, null); assert.equal(h.delivered.length, 0);
    h.load({ stream: { url: 'https://fixture.invalid/B' } });
    h.emit(session, 'propChanged', ['stream', { url: 'https://fixture.invalid/B' }]);
    session.sent[1].reject(new Error('synthetic transmission failure')); await tick();
    assert.equal(h.flush().stream.url, 'https://fixture.invalid/B');
    assert.equal(h.delivered.at(-1).event, 'error');
    assert.equal(h.delivered.at(-1).args[0].action.commandName, 'load');
    h.cleanup();
});

test('outbound chunk IDs only assemble one message; custom actions have no playback correlation field', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const action = { type: 'command', commandName: 'load', commandArgs: { stream: { url: 'x'.repeat(40001) } } };
    await h.transport.sendMessage(action);
    assert.equal(session.sent.length, 3);
    assert.ok(session.sent.every(({ namespace, message }) => namespace === NAMESPACE && message.id === session.sent[0].message.id));
    assert.deepEqual(JSON.parse(session.sent.map(({ message }) => message.chunk).join('')), action);
    assert.ok(session.sent.every(({ message }, index) => message.index === index && message.length === 3));
    h.cleanup();
});

test('an SDK RESUMED session is subscribed without enabling saved-session resume', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_RESUMED', session);
    assert.equal(session.added.length, 6);
    h.emit(session, 'propChanged', ['stream', { url: 'resumed' }]); assert.equal(h.received.length, 1);
    const app = fs.readFileSync(path.resolve(__dirname, '../src/App/App.js'), 'utf8');
    assert.match(app, /resumeSavedSession:\s*false/);
    h.cleanup();
});

test('RESUMED after STARTED on the same session leaves its existing subscription intact', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    h.state('SESSION_RESUMED', session);
    h.emit(session, 'propChanged', ['time', 21]);
    assert.equal(session.added.length, 6); assert.equal(h.received.length, 1);
    h.cleanup();
});

test('transport without a current session rejects send rather than implying a load completed', async () => {
    const h = await harness();
    await assert.rejects(h.transport.sendMessage({ type: 'command', commandName: 'load' }), /Session not started/);
    assert.equal(h.received.length, 0); h.cleanup();
});
