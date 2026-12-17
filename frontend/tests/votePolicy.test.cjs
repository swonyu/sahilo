const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldOffer, markShown, snooze, voteErrorMessage, SNOOZE_MS } = require('../src/App/votePolicy');

const store = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) }; };

test('the prompt is offered at random, after a delay, at most once per session', () => {
    const session = store();
    const local = store();
    assert.equal(shouldOffer({ path: '/', random: () => 0.9, session, local }).offer, false, 'most visits do not ask');
    const yes = shouldOffer({ path: '/', random: () => 0.1, session, local });
    assert.equal(yes.offer, true);
    assert.ok(yes.delayMs >= 20000 && yes.delayMs <= 60000);
    markShown(session);
    assert.equal(shouldOffer({ path: '/', random: () => 0, session, local }).reason, 'shown');
});

test('never in the player, and "Not now" snoozes for a day', () => {
    assert.equal(shouldOffer({ path: '/player/x', random: () => 0 }).reason, 'player');
    const local = store();
    snooze(local, 1000);
    assert.equal(shouldOffer({ path: '/', random: () => 0, session: store(), local, now: 1000 + SNOOZE_MS - 1 }).reason, 'snoozed');
    assert.equal(shouldOffer({ path: '/', random: () => 0, session: store(), local, now: 1000 + SNOOZE_MS + 1 }).offer, true);
});

test('blocked storage does not break the decision', () => {
    const broken = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
    assert.equal(shouldOffer({ path: '/', random: () => 0, session: broken, local: broken }).offer, true);
    assert.doesNotThrow(() => { markShown(broken); snooze(broken); });
});

test('vote errors explain what to do', () => {
    assert.match(voteErrorMessage(401, null), /sign in/);
    assert.match(voteErrorMessage(409, 'poll_closed'), /closed/);
    assert.match(voteErrorMessage(0, null), /connection/);
    assert.match(voteErrorMessage(503, 'unavailable'), /try again/);
});

test('prompt preferences remain separate when accounts share a browser', () => {
    const session = store(); const local = store();
    markShown(session, 'first-account'); snooze(local, 1000, 'first-account');
    assert.equal(shouldOffer({ accountId: 'first-account', session, local, now: 1001 }).reason, 'shown');
    assert.equal(shouldOffer({ accountId: 'second-account', random: () => 0, session, local, now: 1001 }).offer, true);
});

test('preview switching discards old playback promises and always stops the previous audio', async () => {
    const { createPreviewController, SAMPLE_MS } = require('../src/App/votePolicy');
    const elements = []; const timers = new Map(); const states = []; let timerId = 0;
    const controller = createPreviewController({
        createAudio: () => {
            let resolve;
            const element = { duration: 60, currentTime: 0, paused: false, play: () => new Promise((done) => { resolve = done; }),
                pause() { this.paused = true; }, removeAttribute() { this.src = ''; }, load() {}, ready() { resolve(); } };
            elements.push(element); return element;
        },
        onState: (state) => states.push(state),
        setTimer: (callback, delay) => { assert.equal(delay, SAMPLE_MS); timers.set(++timerId, callback); return timerId; },
        clearTimer: (id) => timers.delete(id),
    });
    const first = controller.start({ id: 'a', previewUrl: 'https://preview.test/a', previewStart: 10 });
    elements[0].onloadedmetadata(); assert.equal(elements[0].currentTime, 10);
    const second = controller.start({ id: 'b', previewUrl: 'https://preview.test/b', previewStart: 0 });
    assert.equal(elements[0].paused, true); assert.equal(elements[0].onerror, null);
    elements[0].ready(); await first; assert.equal(timers.size, 0, 'stopped sample cannot restart its timer');
    elements[1].ready(); await second; assert.equal(timers.size, 1);
    [...timers.values()][0](); assert.equal(elements[1].paused, true); assert.equal(timers.size, 0);
    assert.equal(states.at(-1).playing, null);
});

test('destroying a preview releases audio without late state updates', async () => {
    const { createPreviewController } = require('../src/App/votePolicy');
    let release; let element; let notifications = 0;
    const controller = createPreviewController({ createAudio: () => (element = { play: () => new Promise((resolve) => { release = resolve; }), pause() {}, removeAttribute() {}, load() {} }), onState: () => notifications++ });
    const playing = controller.start({ id: 'a', previewUrl: 'https://preview.test/a' });
    const before = notifications; controller.destroy(); release(); await playing;
    assert.equal(notifications, before); assert.equal(element.onended, null); assert.equal(element.onerror, null);
});
