const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, frames, NAMESPACE } = require('./helpers/chromecastHarness.cjs');

// Defensive SDK fault injection, not a claim that a deployed SDK exhibited
// these faults. Its public listener API specifies neither no-throw behavior nor
// atomicity when an operation fails, so cover failures before and after effects.
function failOnce(session, method, phase, eventName) {
    const original = session[method], error = new Error(`${method} ${phase} failure`);
    let armed = true;
    session[method] = function(...args) {
        if (armed && (!eventName || args[0] === eventName)) {
            armed = false;
            if (phase === 'before') throw error;
            original.apply(this, args);
            throw error;
        }
        return original.apply(this, args);
    };
    return error;
}
const listenerCount = (session) => session.messages.listenerCount(NAMESPACE)
    + session.events.eventNames().reduce((count, name) => count + session.events.listenerCount(name), 0);
const invoke = (callback) => callback(NAMESPACE, JSON.stringify(frames({ event: 'ended', args: [] })[0]));

for (const phase of ['before', 'after']) {
    for (const method of ['addMessageListener', 'addEventListener']) {
        test(`STARTED notification survives ${method} failure ${phase} its side effect`, async () => {
            const h = await harness(), session = h.session(), states = [];
            h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => states.push(sessionState));
            const error = failOnce(session, method, phase);
            assert.throws(() => h.state('SESSION_STARTED', session), (value) => value === error);
            assert.deepEqual(states, ['SESSION_STARTED']);
            h.cleanup();
        });
    }
    for (const method of ['removeMessageListener', 'removeEventListener']) {
        test(`ENDED notification survives ${method} failure ${phase} its side effect`, async () => {
            const h = await harness(), session = h.session(), states = [];
            h.state('SESSION_STARTED', session);
            h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => states.push(sessionState));
            const error = failOnce(session, method, phase);
            assert.throws(() => h.state('SESSION_ENDED', session), (value) => value === error);
            assert.deepEqual(states, ['SESSION_ENDED']);
            h.cleanup();
        });

        test(`ENDING cleanup continues after ${method} fails ${phase}; surviving old callbacks stay stale`, async () => {
            const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
            const callbacks = [...session.added], receivedProperties = [];
            for (const name of Object.values(h.framework.SessionEventType)) h.transport.on(name, (value) => receivedProperties.push(value));
            const attempts = [];
            for (const operation of ['removeMessageListener', 'removeEventListener']) {
                const original = session[operation];
                session[operation] = function(...args) { attempts.push([operation, args[0]]); return original.apply(this, args); };
            }
            const error = failOnce(session, method, phase);
            assert.throws(() => h.state('SESSION_ENDED', session), (value) => value === error);
            // A failure before removal may leave exactly its SDK listener behind,
            // but it must not skip the other five removals or retain ownership.
            assert.equal(attempts.length, phase === 'before' ? 5 : 6);
            assert.equal(listenerCount(session), phase === 'before' ? 1 : 0);
            callbacks.forEach(([kind, , callback]) => kind === 'message' ? invoke(callback) : callback({ stale: true }));
            assert.equal(h.received.length, 0); assert.equal(receivedProperties.length, 0);
            h.cleanup();
        });

        test(`replacement starts despite old ${method} failure ${phase}, and preserves the error`, async () => {
            const h = await harness(), old = h.session('old'), current = h.session('current');
            h.state('SESSION_STARTED', old); const stale = old.savedMessageListener(), states = [];
            h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => states.push(sessionState));
            const error = failOnce(old, method, phase);
            assert.throws(() => h.state('SESSION_STARTED', current), (value) => value === error);
            assert.equal(listenerCount(current), 6); assert.deepEqual(states, ['SESSION_STARTED']);
            invoke(stale); assert.equal(h.received.length, 0);
            h.emit(current, 'propValue', ['time', 3]); assert.equal(h.received.length, 1);
            h.state('SESSION_STARTED', current); assert.equal(current.added.length, 6);
            h.cleanup();
        });
    }

    for (const [method, eventName] of [
        ['addMessageListener', null], ['addEventListener', 'applicationstatuschanged'],
        ['addEventListener', 'volumechanged'], ['addEventListener', 'mediasession'],
    ]) {
        test(`partial registration rolls back and repeated STARTED recovers: ${method}/${eventName || 'message'} ${phase}`, async () => {
            const h = await harness(), session = h.session(), error = failOnce(session, method, phase, eventName);
            assert.throws(() => h.state('SESSION_STARTED', session), (value) => value === error);
            assert.equal(listenerCount(session), 0);
            const obsolete = session.added.filter(([kind]) => kind === 'message').map(([, , callback]) => callback);
            h.state('SESSION_STARTED', session); assert.equal(listenerCount(session), 6);
            obsolete.forEach(invoke); assert.equal(h.received.length, 0);
            h.emit(session, 'propChanged', ['time', 7]); assert.equal(h.received.length, 1);
            h.cleanup();
        });
    }
}

test('registration error survives a rollback-removal error, and the partial owner never revives', async () => {
    const h = await harness(), session = h.session();
    const registrationError = failOnce(session, 'addEventListener', 'after', 'volumechanged');
    failOnce(session, 'removeMessageListener', 'before');
    assert.throws(() => h.state('SESSION_STARTED', session), (value) => value === registrationError);
    const oldCallback = session.savedMessageListener();
    h.state('SESSION_STARTED', session);
    invoke(oldCallback); assert.equal(h.received.length, 0);
    h.emit(session, 'propChanged', ['time', 2]); assert.equal(h.received.length, 1);
    h.cleanup();
});

test('SDK removals can synchronously invoke captured callbacks without reviving ownership', async () => {
    const h = await harness(), session = h.session(); h.state('SESSION_STARTED', session);
    const originalMessage = session.removeMessageListener, originalEvent = session.removeEventListener, properties = [];
    for (const name of Object.values(h.framework.SessionEventType)) h.transport.on(name, (event) => properties.push(event));
    session.removeMessageListener = function(namespace, callback) { invoke(callback); return originalMessage.call(this, namespace, callback); };
    session.removeEventListener = function(name, callback) { callback({ stale: true }); return originalEvent.call(this, name, callback); };
    h.state('SESSION_ENDED', session);
    assert.equal(h.received.length, 0); assert.equal(properties.length, 0); assert.equal(listenerCount(session), 0);
    h.cleanup();
});

for (const state of ['SESSION_STARTED', 'SESSION_ENDED']) {
    test(`a throwing ${state} observer cannot interrupt subscription setup/cleanup`, async () => {
        const h = await harness(), session = h.session(), error = new Error('observer failure');
        if (state === 'SESSION_ENDED') h.state('SESSION_STARTED', session);
        h.transport.on(h.framework.CastContextEventType.SESSION_STATE_CHANGED, () => { throw error; });
        assert.throws(() => h.state(state, session), (value) => value === error);
        assert.equal(listenerCount(session), state === 'SESSION_STARTED' ? 6 : 0);
        h.emit(session, 'propChanged', ['time', 9]); assert.equal(h.received.length, state === 'SESSION_STARTED' ? 1 : 0);
        h.cleanup();
    });
}
