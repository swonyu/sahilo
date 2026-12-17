const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, frames, NAMESPACE } = require('./helpers/chromecastHarness.cjs');

// Desired session lifecycle invariants. Unlike ordering characterization,
// these fail on the a4aaf704 transport and exercise the bounded correction.
test('an incomplete message from an ended session cannot complete in a new session with the same chunk ID', async () => {
    const h = await harness(), first = h.session('first'), second = h.session('second');
    const message = { event: 'propChanged', args: ['stream', { url: 'old' }] }, chunks = frames(message, 'collision', 2);
    h.state('SESSION_STARTED', first); first.receive(chunks[0]); h.state('SESSION_ENDED', first);
    h.state('SESSION_STARTED', second); second.receive(chunks[1]);
    assert.equal(h.received.length, 0);
    second.receive(chunks[0]); assert.deepEqual(h.received, [message]);
    h.cleanup();
});

test('saved callbacks from an ended session cannot emit messages, errors, or session properties', async () => {
    const h = await harness(), first = h.session('first'), second = h.session('second');
    h.state('SESSION_STARTED', first);
    const oldMessage = first.savedMessageListener(), oldEvents = first.added.filter(([kind]) => kind === 'event');
    const forwarded = [];
    for (const [, name] of oldEvents) h.transport.on(name, (value) => forwarded.push(value));
    h.state('SESSION_ENDED', first); h.state('SESSION_STARTED', second);
    oldMessage(NAMESPACE, JSON.stringify(frames({ event: 'ended', args: [] })[0]));
    oldMessage(NAMESPACE, 'malformed old message');
    oldEvents.forEach(([, , callback]) => callback({ stale: true }));
    assert.equal(h.received.length, 0); assert.equal(h.messageErrors.length, 0); assert.equal(forwarded.length, 0);
    h.emit(second, 'propChanged', ['time', 42]); assert.equal(h.received.length, 1);
    h.cleanup();
});

test('stale stream and reused track events cannot reach the active sender, facade, or hook after reconnect', async () => {
    const h = await harness(), first = h.session('first'), second = h.session('second');
    const current = { stream: { url: 'https://fixture.invalid/current' } };
    h.state('SESSION_STARTED', first); h.load({ stream: { url: 'https://fixture.invalid/old' } });
    const staleCallback = first.savedMessageListener();
    h.state('SESSION_ENDED', first); h.state('SESSION_STARTED', second); h.load(current);
    h.emit(second, 'propChanged', ['stream', current.stream]);
    const delivered = h.delivered.length;
    for (const message of [
        { event: 'propChanged', args: ['stream', { url: 'https://fixture.invalid/old' }] },
        { event: 'propValue', args: ['stream', null] },
        { event: 'extraSubtitlesTrackLoaded', args: [{ id: 'reused' }] },
    ]) staleCallback(NAMESPACE, JSON.stringify(frames(message)[0]));
    assert.equal(h.flush().stream.url, current.stream.url);
    assert.equal(h.flush().streamSelection, current);
    assert.equal(h.delivered.length, delivered);
    h.cleanup();
});

test('all current session properties, malformed-message errors and legacy controls keep working', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const events = [];
    for (const name of Object.values(h.framework.SessionEventType)) {
        h.transport.on(name, (value) => events.push([name, value]));
        session.events.emit(name, { current: true });
    }
    assert.equal(events.length, 5);
    assert.ok(events.every(([, value]) => value.current));
    session.savedMessageListener()(NAMESPACE, 'malformed current message');
    assert.equal(h.messageErrors.length, 1);
    h.load({ stream: { url: 'https://fixture.invalid/current' } });
    h.controller.setPaused(true); h.controller.setTime(5000); h.controller.setSubtitlesTrack('ara');
    h.controller.addExtraSubtitlesTracks([{ id: 'extra', url: 'https://fixture.invalid/sub.vtt' }]);
    assert.deepEqual(session.sent.map(({ message }) => JSON.parse(message.chunk)).slice(1), [
        { type: 'setProp', propName: 'paused', propValue: true },
        { type: 'setProp', propName: 'time', propValue: 5000 },
        { type: 'setProp', propName: 'selectedSubtitlesTrackId', propValue: 'ara' },
        { type: 'setProp', propName: 'selectedExtraSubtitlesTrackId', propValue: null },
        { type: 'command', commandName: 'addExtraSubtitlesTracks', commandArgs: { tracks: [{ id: 'extra', url: 'https://fixture.invalid/sub.vtt' }] } },
    ]);
    h.cleanup();
});

test('a new STARTED session detaches the old one even when its ENDED notification has not arrived', async () => {
    const h = await harness(), first = h.session('first'), second = h.session('second');
    h.state('SESSION_STARTED', first); h.state('SESSION_STARTED', second);
    assert.equal(first.messages.listenerCount(NAMESPACE), 0);
    assert.equal(first.removed.length, 6);
    h.emit(first, 'propChanged', ['stream', { url: 'old' }]); assert.equal(h.received.length, 0);
    h.state('SESSION_ENDED', first);
    h.emit(second, 'propChanged', ['stream', { url: 'new' }]); assert.equal(h.received.length, 1);
    assert.equal(second.messages.listenerCount(NAMESPACE), 1);
    h.cleanup();
});

test('duplicate STARTED notification is idempotent and does not discard partial current messages', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const message = { event: 'propChanged', args: ['time', 20] }, chunks = frames(message, 'partial', 2);
    session.receive(chunks[0]); h.state('SESSION_STARTED', session); session.receive(chunks[1]);
    assert.equal(session.added.length, 6);
    assert.deepEqual(h.received, [message]); h.cleanup();
});

test('reusing the same session object after ENDED does not revive its old callback or partial messages', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const staleCallback = session.savedMessageListener();
    const message = { event: 'propChanged', args: ['time', 80] }, chunks = frames(message, 'reused', 2);
    session.receive(chunks[0]); h.state('SESSION_ENDED', session); h.state('SESSION_STARTED', session);
    staleCallback(NAMESPACE, JSON.stringify(chunks[1]));
    assert.equal(h.received.length, 0);
    session.receive(chunks[1]); assert.equal(h.received.length, 0);
    session.receive(chunks[0]); assert.deepEqual(h.received, [message]); h.cleanup();
});

test('lifecycle cleanup is complete before ENDED observers can deliver a captured old callback', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const staleCallback = session.savedMessageListener();
    h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => {
        if (sessionState === 'SESSION_ENDED') staleCallback(NAMESPACE, JSON.stringify(frames({ event: 'ended', args: [] })[0]));
    });
    h.state('SESSION_ENDED', session);
    assert.equal(h.received.length, 0); assert.equal(session.removed.length, 6);
    h.cleanup();
});

test('STARTED observers see the current receive subscription and lifecycle notifications still arrive once', async () => {
    const h = await harness(), session = h.session(), states = [];
    h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => {
        states.push(sessionState);
        if (sessionState === 'SESSION_STARTED') h.emit(session, 'propValue', ['time', 25]);
    });
    h.state('SESSION_STARTING', session); h.state('SESSION_STARTED', session); h.state('SESSION_ENDED', session);
    assert.equal(h.received.length, 1);
    assert.deepEqual(states, ['SESSION_STARTING', 'SESSION_STARTED', 'SESSION_ENDED']);
    h.cleanup();
});

test('RESUMED observers see one current receive subscription using real SDK session event values', async () => {
    const h = await harness(), session = h.session('resumed'), states = [];
    assert.equal(h.framework.CastSession.MEDIA_SESSION, undefined);
    h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => {
        states.push(sessionState);
        if (sessionState === 'SESSION_RESUMED') h.emit(session, 'propValue', ['time', 26]);
    });
    h.state('SESSION_RESUMED', session);
    assert.deepEqual(session.added.filter(([kind]) => kind === 'event').map(([, name]) => name), Object.values(h.framework.SessionEventType));
    assert.deepEqual(states, ['SESSION_RESUMED']); assert.equal(h.received.length, 1);
    h.state('SESSION_ENDED', session); h.cleanup();
});

test('RESUMED replacement detaches the prior session and its late ENDED cannot detach the current receiver', async () => {
    const h = await harness(), first = h.session('first'), second = h.session('resumed');
    h.state('SESSION_STARTED', first); const stale = first.savedMessageListener();
    h.state('SESSION_RESUMED', second);
    assert.equal(first.messages.listenerCount(NAMESPACE), 0); assert.equal(first.removed.length, 6);
    stale(NAMESPACE, JSON.stringify(frames({ event: 'stale', args: [] })[0]));
    stale(NAMESPACE, 'malformed stale message');
    h.state('SESSION_ENDED', first);
    assert.equal(h.received.length, 0); assert.equal(h.messageErrors.length, 0);
    h.emit(second, 'propChanged', ['time', 27]); assert.equal(h.received.length, 1);
    assert.equal(second.messages.listenerCount(NAMESPACE), 1);
    h.state('SESSION_ENDED', second); h.cleanup();
});

test('duplicate RESUMED retains partial messages and ENDED invalidates all captured callbacks', async () => {
    const h = await harness(), session = h.session('resumed'); h.state('SESSION_RESUMED', session);
    const message = { event: 'propChanged', args: ['time', 28] }, chunks = frames(message, 'resumed-partial', 2);
    session.receive(chunks[0]); h.state('SESSION_RESUMED', session); session.receive(chunks[1]);
    assert.equal(session.added.length, 6); assert.deepEqual(h.received, [message]);
    const callbacks = [...session.added], properties = [];
    for (const name of Object.values(h.framework.SessionEventType)) h.transport.on(name, (value) => properties.push(value));
    h.state('SESSION_ENDED', session);
    assert.equal(session.removed.length, 6); assert.equal(session.messages.listenerCount(NAMESPACE), 0);
    assert.equal(session.events.eventNames().length, 0);
    callbacks.forEach(([kind, , callback]) => kind === 'message' ? callback(NAMESPACE, JSON.stringify(chunks[0])) : callback({ stale: true }));
    assert.equal(h.received.length, 1); assert.equal(properties.length, 0); h.cleanup();
});

test('failed RESUMED registration is invalidated and can retry without reviving its partial owner', async () => {
    const h = await harness(), session = h.session('resumed'), failure = new Error('synthetic resumed registration failure');
    const original = session.addEventListener; let armed = true;
    session.addEventListener = function(name, callback) {
        original.call(this, name, callback);
        if (armed && name === h.framework.SessionEventType.VOLUME_CHANGED) { armed = false; throw failure; }
    };
    assert.throws(() => h.state('SESSION_RESUMED', session), (error) => error === failure);
    const stale = session.added.find(([kind]) => kind === 'message')[2];
    assert.equal(session.messages.listenerCount(NAMESPACE), 0); assert.equal(session.events.eventNames().length, 0);
    h.state('SESSION_RESUMED', session);
    stale(NAMESPACE, JSON.stringify(frames({ event: 'stale', args: [] })[0])); assert.equal(h.received.length, 0);
    h.emit(session, 'propChanged', ['time', 29]); assert.equal(h.received.length, 1);
    h.state('SESSION_ENDED', session); h.cleanup();
});
