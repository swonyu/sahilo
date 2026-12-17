const test = require('node:test');
const assert = require('node:assert/strict');
const { ENDPOINT, loadAnnouncement, createPoller } = require('../src/App/NeonWinnerAnnouncement/neonAnnouncementClient');
const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
test('client uses fixed same-origin path with no-store and bounded measured timing', async () => {
    let now = 10;
    const r = await loadAnnouncement({ now: () => now, fetchImpl: async (url, options) => {
        assert.equal(url, ENDPOINT); assert.equal(url, '/neon-announcement.json');
        assert.equal(options.credentials, 'same-origin'); assert.equal(options.redirect, 'error'); assert.equal(options.cache, 'no-store');
        now = 14; return json({ schemaVersion: 1, serverNow: 100, announcement: null });
    } });
    assert.equal(r.requestStartedAt, 10); assert.equal(r.receivedAt, 14); assert.equal(r.snapshot.announcement, null);
});
test('client rejects error, wrong content type, oversized and malformed responses', async () => {
    for (const response of [new Response('private', { status: 503 }), new Response('<html>login</html>'),
        new Response('x'.repeat(17000), { headers: { 'content-type': 'application/json' } }),
        new Response('{', { headers: { 'content-type': 'application/json' } })]) {
        await assert.rejects(loadAnnouncement({ fetchImpl: async () => response }));
    }
});
test('aborted client makes no request and timeout cancels in flight', async () => {
    const signal = AbortSignal.abort();
    await assert.rejects(loadAnnouncement({ signal, fetchImpl: () => { throw Error('must not call'); } }));
    let aborted = false;
    await assert.rejects(loadAnnouncement({ timeoutMs: 5, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { aborted = true; reject(Error('aborted')); });
    }) }));
    assert.equal(aborted, true);
});
test('disabled and ineligible poller perform no network work', async () => {
    let calls = 0; const values = [];
    for (const enabled of [false, true]) {
        const p = createPoller({ enabled, eligible: () => false, publish: v => values.push(v), load: async () => { calls++; } });
        await p.refresh(); p.stop();
    }
    assert.equal(calls, 0); assert.ok(values.every(v => v === undefined));
});
test('new request supersedes old result and failure immediately withdraws', async () => {
    const waiting = [], published = [];
    const p = createPoller({ enabled: true, eligible: () => true, publish: v => published.push(v),
        load: ({ signal }) => new Promise((resolve, reject) => { waiting.push({ signal, resolve, reject }); }) });
    const first = p.refresh(), second = p.refresh(); assert.equal(waiting[0].signal.aborted, true);
    waiting[1].resolve({ snapshot: 'new' }); await second;
    waiting[0].resolve({ snapshot: 'old' }); await first; assert.deepEqual(published, [{ snapshot: 'new' }]);
    const third = p.refresh(); waiting[2].reject(Error('failed')); await third; assert.equal(published.at(-1), undefined);
    p.stop();
});
test('unsafe transition or stop discards pending response', async () => {
    let safe = true, resolve; const values = [];
    const p = createPoller({ enabled: true, eligible: () => safe, publish: v => values.push(v), load: () => new Promise(r => { resolve = r; }) });
    const a = p.refresh(); safe = false; resolve({ snapshot: 'must not show' }); await a; assert.equal(values.at(-1), undefined);
    safe = true; const b = p.refresh(); p.stop(); resolve({ snapshot: 'must not show either' }); await b;
    assert.ok(values.every(v => v === undefined));
});
