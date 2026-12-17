import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mountMangaReader } from './integrations/manga-reader.mjs';

const archive = () => ({ bytes: Buffer.from('504b0304', 'hex'), filename: 'synthetic.cbz' });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
// Isolate the mounted download handler so work completion and HTTP finish/close
// are deterministic, without depending on operating-system socket buffer sizes.
function fixture(download) {
  let router;
  mountMangaReader({ use(_path, value) { router = value; } }, { reader: { download } });
  const handler = router.stack.find(layer => layer.route?.path === '/books/:id/download').route.stack[0].handle;
  return () => {
    const req = { params: { id: 'synthetic' }, auth: { accountId: 'a'.repeat(64) }, aborted: false };
    const res = new EventEmitter();
    Object.assign(res, {
      destroyed: false, writableEnded: false, statusCode: 200, payload: undefined,
      status(code) { this.statusCode = code; return this; },
      set() { return this; },
      send(payload) { this.payload = payload; this.writableEnded = true; return this; },
      json(payload) { this.send(payload); this.emit('finish'); return this; },
    });
    return { req, res, done: handler(req, res),
      close() { req.aborted = true; res.destroyed = true; res.emit('close'); },
      finish() { res.emit('finish'); },
    };
  };
}

test('disconnect cannot free a slot while archive preparation is unfinished', async () => {
  const pending = [];
  const start = fixture(async () => { const work = deferred(); pending.push(work); await work.promise; return archive(); });
  const first = start(), second = start();
  assert.equal(pending.length, 2);
  first.close();
  const blocked = start();
  assert.equal(pending.length, 2, 'a disconnected pending job must keep its slot');
  await blocked.done;
  assert.equal(blocked.res.statusCode, 503);
  assert.equal(blocked.res.payload.code, 'reader_busy');
  pending[0].resolve(); await first.done;
  assert.equal(first.res.payload, undefined, 'do not send an archive after disconnection');
  const third = start(); assert.equal(pending.length, 3);
  second.close(); third.close();
  pending[1].resolve(); pending[2].resolve();
  await Promise.all([second.done, third.done]);
  const fourth = start(); assert.equal(pending.length, 4);
  fourth.close(); pending[3].resolve(); await fourth.done;
});

test('settled adapter work retains its slot until response delivery finishes', async () => {
  let calls = 0;
  const start = fixture(async () => { calls++; return archive(); });
  const first = start(), second = start(); await Promise.all([first.done, second.done]);
  assert.equal(calls, 2);
  const blocked = start(); await blocked.done;
  assert.equal(blocked.res.statusCode, 503); assert.equal(calls, 2);
  first.finish();
  const third = start(); await third.done; assert.equal(calls, 3);
  // Both events are normal for a completed response; they must not double-release.
  first.close();
  const stillBlocked = start(); await stillBlocked.done;
  assert.equal(stillBlocked.res.statusCode, 503); assert.equal(calls, 3);
  second.finish(); third.finish();
});

test('adapter rejection releases its slot only after work and response finish', async () => {
  const pending = [];
  const start = fixture(async () => { const work = deferred(); pending.push(work); await work.promise; return archive(); });
  const first = start(), second = start(); first.close();
  pending[0].reject(Error('synthetic failure')); await first.done;
  const third = start(); assert.equal(pending.length, 3);
  pending[1].reject(Error('synthetic failure')); await second.done;
  const fourth = start(); assert.equal(pending.length, 4);
  third.close(); fourth.close(); pending[2].resolve(); pending[3].resolve();
  await Promise.all([third.done, fourth.done]);
});
