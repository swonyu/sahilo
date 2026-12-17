import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once, EventEmitter } from 'node:events';
import { createFixtureClient } from './test-support/http-client.mjs';

async function fixture(handler, options = {}) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = createFixtureClient(url, { ...options, server });
  return {
    server, url, ...client,
    async cleanup() {
      client.close();
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

// Observe actual starts and TCP handshakes, not elapsed time or response order.
// Top-level tests in this file run sequentially; each has its own server/client.
function observeRequests() {
  const original = http.request, paths = [];
  let connecting = 0, peakConnecting = 0;
  http.request = (...args) => {
    const req = original(...args);
    paths.push(new URL(args[0]).pathname);
    connecting++;
    peakConnecting = Math.max(peakConnecting, connecting);
    let pending = true;
    const done = () => { if (pending) { pending = false; connecting--; } };
    req.on('socket', socket => {
      if (socket.connecting) {
        socket.once('connect', done);
        socket.once('close', done);
      } else done();
    });
    req.on('error', done);
    return req;
  };
  return { paths, peak: () => peakConnecting, restore() { http.request = original; } };
}

test('fixture bounds TCP handshakes while all 192 HTTP requests wait concurrently', { timeout: 5000 }, async t => {
  const held = [], observations = observeRequests();
  const f = await fixture((req, res) => {
    held.push({ req, res });
    if (held.length === 192) f.server.emit('all-requests');
  });
  let accepts = 0, peakAwaitingAccept = 0;
  const originalRequest = http.request;
  http.request = (...args) => {
    const request = originalRequest(...args);
    const outstanding = observations.paths.length - accepts;
    peakAwaitingAccept = Math.max(peakAwaitingAccept, outstanding);
    assert.ok(outstanding <= 16, `started minus accepted exceeded 16: ${outstanding}`);
    return request;
  };
  f.server.prependListener('connection', () => accepts++);
  try {
    const arrived = once(f.server, 'all-requests', { signal: t.signal });
    const responses = Promise.all(Array.from({ length: 192 }, (_, index) =>
      f.request(`/${index}`, { headers: { 'X-Fixture-Session': String(index % 4) } })));
    // Attach failure handling immediately; a transport failure must fail this
    // test instead of waiting at the barrier or becoming an unhandled rejection.
    await Promise.race([arrived, responses]);
    assert.equal(held.length, 192);
    assert.equal(held.filter(({ res }) => res.writableEnded).length, 0);
    assert.equal(observations.peak(), 16);
    assert.equal(accepts, 192);
    assert.equal(peakAwaitingAccept, 16);
    for (const { req, res } of held) {
      assert.equal(req.headers['x-fixture-session'], String(Number(req.url.slice(1)) % 4));
      res.end(req.url);
    }
    const results = await responses;
    assert.deepEqual(results.map(response => response.status), Array(192).fill(200));
    assert.deepEqual(await Promise.all(results.map(response => response.text())),
      Array.from({ length: 192 }, (_, index) => `/${index}`));
  } finally {
    await f.cleanup();
    observations.restore();
  }
});

test('aborting a queued fixture request never starts it or blocks other sessions', { timeout: 5000 }, async () => {
  let held;
  const observations = observeRequests();
  const f = await fixture((req, res) => {
    if (req.url === '/hold') held = res;
    else res.end('ok');
  }, { maxConnecting: 1 });
  try {
    const first = f.request('/hold');
    const controller = new AbortController();
    const cancelled = f.request('/cancelled', { signal: controller.signal });
    const rejection = assert.rejects(cancelled, /synthetic cancellation/);
    const next = f.request('/next');
    assert.deepEqual(observations.paths, ['/hold']);
    controller.abort(new Error('synthetic cancellation'));
    await rejection;
    assert.equal((await next).status, 200);
    assert.deepEqual(observations.paths, ['/hold', '/next']);
    assert.equal(held.writableEnded, false, 'HTTP work must not wait for a prior response');
    held.end('ok');
    assert.equal((await first).status, 200);
  } finally {
    await f.cleanup();
    observations.restore();
  }
});

test('aborting a connecting request releases its slot without retrying it', { timeout: 5000 }, async () => {
  const f = await fixture((_req, res) => res.end('ok'), { maxConnecting: 1 });
  const observations = observeRequests();
  try {
    const controller = new AbortController();
    const cancelled = f.request('/cancelled', { signal: controller.signal });
    const rejection = assert.rejects(cancelled, /synthetic cancellation/);
    const next = f.request('/next');
    controller.abort(new Error('synthetic cancellation'));
    await rejection;
    assert.equal((await next).status, 200);
    assert.deepEqual(observations.paths, ['/cancelled', '/next']);
  } finally {
    await f.cleanup();
    observations.restore();
  }
});

test('closing a fixture cancels queued requests before opening their sockets', { timeout: 5000 }, async () => {
  const f = await fixture((_req, res) => res.end('ok'), { maxConnecting: 1 });
  const observations = observeRequests();
  try {
    const requests = Array.from({ length: 6 }, (_, index) => f.request(`/${index}`));
    const results = Promise.allSettled(requests);
    f.close();
    assert.deepEqual((await results).map(result => result.status), Array(6).fill('rejected'));
    await assert.rejects(f.request('/after-close'), /client is closed/);
    assert.deepEqual(observations.paths, ['/0']);
  } finally {
    await f.cleanup();
    observations.restore();
  }
});

test('pre-aborted signals open no sockets and non-Error abort reasons still clean up', { timeout: 5000 }, async () => {
  const f = await fixture((_req, res) => res.end('ok'), { maxConnecting: 1 });
  const observations = observeRequests();
  try {
    const before = new AbortController();
    before.abort('synthetic cancellation');
    await assert.rejects(f.request('/never-started', { signal: before.signal }), /Fixture request aborted/);
    assert.deepEqual(observations.paths, []);
    const active = new AbortController();
    const rejected = assert.rejects(f.request('/cancelled', { signal: active.signal }), /Fixture request aborted/);
    const next = f.request('/next');
    active.abort('synthetic cancellation');
    await rejected;
    assert.equal((await next).status, 200);
    assert.deepEqual(observations.paths, ['/cancelled', '/next']);
  } finally {
    await f.cleanup();
    observations.restore();
  }
});

test('failed connections release slots and each queued request fails once', { timeout: 5000 }, async () => {
  const f = await fixture((_req, res) => res.end('ok'));
  const client = createFixtureClient(f.url, { server: f.server, maxConnecting: 1 });
  await f.cleanup();
  const observations = observeRequests();
  try {
    const results = await Promise.allSettled(Array.from({ length: 3 }, (_, index) => client.request(`/${index}`)));
    assert.deepEqual(results.map(result => result.status), Array(3).fill('rejected'));
    assert.deepEqual(results.map(result => result.reason.code), Array(3).fill('ECONNREFUSED'));
    assert.deepEqual(observations.paths, ['/0', '/1', '/2']);
  } finally {
    client.close();
    observations.restore();
  }
});

test('truncated fixture responses reject rather than hanging or resolving partial data', { timeout: 5000 }, async () => {
  const f = await fixture((req, res) => {
    if (req.url === '/truncated') {
      res.writeHead(200, { 'Content-Length': '100' });
      res.write('partial');
      setImmediate(() => res.destroy());
    } else res.end('ok');
  }, { maxConnecting: 1 });
  try {
    await assert.rejects(f.request('/truncated'), { code: 'ECONNRESET' });
    assert.equal(await (await f.request('/next')).text(), 'ok');
  } finally {
    await f.cleanup();
  }
});

test('synchronous request failures release slots and invalid dial limits are rejected', { timeout: 5000 }, async () => {
  for (const maxConnecting of [0, -1, 1.5, Infinity])
    assert.throws(() => createFixtureClient('http://127.0.0.1', { maxConnecting }), RangeError);
  const f = await fixture((_req, res) => res.end('ok'), { maxConnecting: 1 });
  try {
    await assert.rejects(f.request('/', { method: '\n' }), { code: 'ERR_INVALID_HTTP_TOKEN' });
    assert.equal((await f.request('/next')).status, 200);
  } finally {
    await f.cleanup();
  }
});

// Delay only this helper's accept observation, never the server's actual HTTP
// processing. Each release is explicit, not a timing retry or arbitrary sleep.
function holdAccepts(server) {
  const originalOn = server.on, originalRemove = server.removeListener;
  const queued = [], listeners = new Map(), events = new EventTarget();
  server.on = function (name, listener) {
    if (name !== 'connection') return originalOn.call(this, name, listener);
    const wrapped = socket => {
      queued.push({ listener, socket });
      events.dispatchEvent(new Event('queued'));
    };
    listeners.set(listener, wrapped);
    return originalOn.call(this, name, wrapped);
  };
  server.removeListener = function (name, listener) {
    return originalRemove.call(this, name, listeners.get(listener) || listener);
  };
  return {
    queued,
    async waitFor(count, signal) {
      while (queued.length < count) await once(events, 'queued', { signal });
    },
    deliver(entry) { entry.listener(entry.socket); },
    restore() { server.on = originalOn; server.removeListener = originalRemove; },
  };
}

async function heldFixture(options = {}) {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const accepts = holdAccepts(server);
  const client = createFixtureClient(`http://127.0.0.1:${server.address().port}`, { server, ...options });
  return {
    server, accepts, ...client,
    async cleanup() {
      client.close();
      accepts.restore();
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    },
  };
}

function captureRequests() {
  const original = http.request, requests = [], sockets = [], paths = [];
  const events = new EventTarget();
  http.request = (...args) => {
    const request = original(...args);
    requests.push(request);
    paths.push(new URL(args[0]).pathname);
    request.on('socket', socket => {
      sockets.push(socket);
      socket.once('connect', () => events.dispatchEvent(new Event('connected')));
    });
    return request;
  };
  return { requests, sockets, paths, events, restore() { http.request = original; } };
}

test('client connect alone cannot recycle an admission before owned server acceptance', { timeout: 5000 }, async t => {
  const f = await heldFixture({ maxConnecting: 1 });
  const observed = captureRequests();
  let results;
  try {
    const connected = once(observed.events, 'connected', { signal: t.signal });
    const requested = once(f.server, 'request', { signal: t.signal });
    results = Promise.allSettled([f.request('/first'), f.request('/second')]);
    await Promise.all([connected, requested]);
    assert.equal(observed.requests.length, 1, 'client connect must not start the second request');
    assert.equal(f.accepts.queued.length, 1);
    const nextConnected = once(observed.events, 'connected', { signal: t.signal });
    f.accepts.deliver(f.accepts.queued[0]);
    assert.equal(observed.requests.length, 2);
    await nextConnected;
    await f.accepts.waitFor(2, t.signal);
    f.accepts.deliver(f.accepts.queued[1]);
  } finally {
    await f.cleanup();
    if (results) assert.deepEqual((await results).map(result => result.status), ['rejected', 'rejected']);
    observed.restore();
  }
});

test('late duplicate and foreign accepts cannot release another socket admission', { timeout: 5000 }, async t => {
  const f = await heldFixture({ maxConnecting: 1 });
  const observed = captureRequests();
  let results;
  try {
    const firstConnected = once(observed.events, 'connected', { signal: t.signal });
    const requested = once(f.server, 'request', { signal: t.signal });
    results = Promise.allSettled([f.request('/first'), f.request('/second'), f.request('/third')]);
    await Promise.all([firstConnected, requested]);
    const first = f.accepts.queued[0];
    const secondConnected = once(observed.events, 'connected', { signal: t.signal });
    f.accepts.deliver(first);
    await secondConnected;
    await f.accepts.waitFor(2, t.signal);
    assert.equal(observed.requests.length, 2);
    f.accepts.deliver(first);
    assert.equal(observed.requests.length, 2, 'duplicate consumed accept is not a spare credit');
    const foreign = { listener: first.listener, socket: new EventEmitter() };
    Object.assign(foreign.socket, { remoteAddress: '127.0.0.1', remotePort: 1, destroyed: false });
    f.accepts.deliver(foreign);
    assert.equal(observed.requests.length, 2, 'unmatched accept cannot release a different port');
    foreign.socket.destroyed = true;
    foreign.socket.emit('close');
    assert.equal(foreign.socket.listenerCount('close'), 0);
    const thirdConnected = once(observed.events, 'connected', { signal: t.signal });
    f.accepts.deliver(f.accepts.queued[1]);
    await thirdConnected;
    await f.accepts.waitFor(3, t.signal);
    f.accepts.deliver(f.accepts.queued[2]);
  } finally {
    await f.cleanup();
    if (results) await results;
    observed.restore();
  }
});

test('abort destroys immediately but stale accept and close events cannot revive a released permit', { timeout: 5000 }, async t => {
  const f = await heldFixture({ maxConnecting: 1 });
  const observed = captureRequests();
  let results;
  try {
    const controller = new AbortController();
    const connected = once(observed.events, 'connected', { signal: t.signal });
    const requested = once(f.server, 'request', { signal: t.signal });
    const cancelled = f.request('/cancelled', { method: 'POST', body: 'synthetic', signal: controller.signal });
    results = Promise.allSettled([cancelled, f.request('/next'), f.request('/last')]);
    await Promise.all([connected, requested]);
    const stale = f.accepts.queued[0];
    const nextConnected = once(observed.events, 'connected', { signal: t.signal });
    controller.abort(new Error('synthetic abort after connect'));
    assert.equal(observed.requests[0].destroyed, true);
    assert.equal(observed.requests.length, 1, 'abort itself is not a recycled admission');
    await nextConnected;
    assert.equal(observed.requests.length, 2);
    f.accepts.deliver(stale);
    f.accepts.deliver(stale);
    observed.sockets[0].emit('close');
    assert.equal(observed.requests.length, 2, 'stale lifecycle events cannot free the next permit');
    f.close();
    for (const entry of f.accepts.queued) f.accepts.deliver(entry);
    assert.equal(observed.requests.length, 2, 'close prevents late callbacks from starting queued work');
    assert.equal(f.server.listenerCount('connection'), 1, 'only the HTTP server listener remains');
  } finally {
    await f.cleanup();
    if (results) assert.deepEqual((await results).map(result => result.status), Array(3).fill('rejected'));
    observed.restore();
  }
});

test('accepted keep-alive sockets are reused without waiting for a second accept', { timeout: 5000 }, async () => {
  const f = await fixture((_req, res) => res.end('ok'), { maxConnecting: 1 });
  let accepts = 0;
  f.server.prependListener('connection', () => accepts++);
  try {
    for (let index = 0; index < 4; index++) assert.equal(await (await f.request(`/${index}`)).text(), 'ok');
    assert.equal(accepts, 1);
  } finally { await f.cleanup(); }
});

test('independent clients on the same server cannot consume one another\'s accepts', { timeout: 5000 }, async t => {
  const f = await heldFixture({ maxConnecting: 1 });
  const other = createFixtureClient(`http://127.0.0.1:${f.server.address().port}`, { server: f.server, maxConnecting: 1 });
  const observed = captureRequests();
  let results;
  try {
    let connects = 0;
    const ready = new Promise(resolve => observed.events.addEventListener('connected', () => { if (++connects === 2) resolve(); }));
    results = Promise.allSettled([f.request('/a'), f.request('/b'), other.request('/c'), other.request('/d')]);
    await Promise.race([ready, once(t.signal, 'abort').then(() => { throw t.signal.reason; })]);
    await f.accepts.waitFor(4, t.signal);
    assert.equal(observed.requests.length, 2);
    // Both helpers observed the first socket. Only its owner's admission moves.
    const firstPort = observed.sockets[0].localPort;
    for (const entry of f.accepts.queued.filter(entry => entry.socket.remotePort === firstPort)) f.accepts.deliver(entry);
    assert.equal(observed.requests.length, 3);
    assert.deepEqual(observed.paths, ['/a', '/c', '/b']);
  } finally {
    other.close();
    await f.cleanup();
    if (results) await results;
    observed.restore();
  }
});

test('deadline cancellation and close dispose of pending accept listeners', { timeout: 5000 }, async () => {
  const f = await heldFixture({ maxConnecting: 1 });
  const observed = captureRequests();
  try {
    const signal = AbortSignal.timeout(50);
    await assert.rejects(f.request('/timeout', { signal }), { name: 'TimeoutError' });
    assert.equal(observed.requests[0].destroyed, true);
    f.close();
    f.close();
    const counts = f.accepts.queued.map(({ socket }) => socket.listenerCount('close'));
    for (const entry of f.accepts.queued) f.accepts.deliver(entry);
    assert.deepEqual(f.accepts.queued.map(({ socket }) => socket.listenerCount('close')), counts, 'late accept after close installs no listener');
    for (const entry of f.accepts.queued) f.accepts.deliver(entry);
    assert.equal(observed.requests.length, 1);
  } finally { await f.cleanup(); observed.restore(); }
});

test('fixture rejects missing, mismatched and HTTPS server origins before any request', { timeout: 5000 }, async () => {
  const f = await fixture((_req, res) => res.end('ok'));
  const observed = observeRequests();
  try {
    assert.throws(() => createFixtureClient(f.url), TypeError);
    for (const url of [f.url.replace('http:', 'https:'), f.url.replace('127.0.0.1', 'localhost'),
      'http://127.0.0.1:1', f.url + '/path', f.url + '?query=1', f.url + '#fragment'])
      assert.throws(() => createFixtureClient(url, { server: f.server }), TypeError);
    for (const route of ['@127.0.0.1:1/', 'http://127.0.0.1:1/', '', null])
      await assert.rejects(f.request(route), /path on its owned server/);
    assert.deepEqual(observed.paths, []);
  } finally { await f.cleanup(); observed.restore(); }
});

test('accept-first and connect-first both require exact live socket identity', { timeout: 5000 }, async () => {
  const f = await fixture(() => {}, { maxConnecting: 1 });
  const original = http.request, requests = [];
  http.request = () => {
    const req = new EventEmitter(), socket = new EventEmitter();
    Object.assign(socket, { localAddress: '127.0.0.1', localPort: 20000 + requests.length, connecting: true });
    req.end = () => queueMicrotask(() => req.emit('socket', socket));
    req.destroy = error => {
      if (req.destroyed) return;
      req.destroyed = true;
      queueMicrotask(() => { req.emit('error', error); socket.emit('close'); });
    };
    requests.push({ req, socket });
    return req;
  };
  const makeAccepted = socket => Object.assign(new EventEmitter(), {
    remoteAddress: socket.localAddress, remotePort: socket.localPort, destroyed: false,
  });
  // Capture only this helper's callback. No fake socket reaches HTTP internals.
  const accept = f.server.listeners('connection').at(-1);
  let results;
  try {
    results = Promise.allSettled([f.request('/accept-first'), f.request('/replacement'),
      f.request('/connect-first'), f.request('/last')]);
    const departed = makeAccepted(requests[0].socket);
    accept(departed);
    departed.destroyed = true;
    departed.emit('close');
    assert.equal(departed.listenerCount('close'), 0);
    const first = makeAccepted(requests[0].socket);
    accept(first); // Acceptance precedes even the client socket assignment.
    await Promise.resolve(); // The explicit socket-assignment microtask above.
    assert.equal(requests.length, 1, 'accept alone cannot exceed the connecting bound');
    requests[0].socket.connecting = false;
    requests[0].socket.emit('connect');
    assert.equal(requests.length, 2);
    await Promise.resolve();
    // Retain both acceptance records until the client connects. A callback
    // from the old record must not delete the replacement at the same key.
    const old = makeAccepted(requests[1].socket);
    const replacement = makeAccepted(requests[1].socket);
    accept(old);
    const lateClose = old.listeners('close')[0];
    accept(replacement);
    lateClose();
    assert.equal(old.listenerCount('close'), 0);
    assert.equal(replacement.listenerCount('close'), 1);
    assert.equal(requests.length, 2);
    requests[1].socket.connecting = false;
    requests[1].socket.emit('connect');
    assert.equal(requests.length, 3, 'the replacement record survives the older close callback');
    await Promise.resolve();
    requests[2].socket.connecting = false;
    requests[2].socket.emit('connect');
    assert.equal(requests.length, 3, 'connect alone cannot exceed the unaccepted bound');
    const stale = makeAccepted(requests[2].socket);
    stale.destroyed = true;
    accept(stale);
    assert.equal(requests.length, 3, 'already closed accepts cannot match a live admission');
    const foreign = makeAccepted(requests[2].socket);
    foreign.remoteAddress = '127.0.0.2';
    accept(foreign);
    assert.equal(requests.length, 3, 'a mismatched address is not the same endpoint');
    accept(makeAccepted(requests[2].socket));
    assert.equal(requests.length, 4);
    f.close();
    assert.equal(foreign.listenerCount('close'), 0);
    accept(makeAccepted(requests[3].socket));
    assert.equal(requests.length, 4);
  } finally {
    f.close();
    if (results) await results;
    http.request = original;
    await f.cleanup();
  }
});

test('abort after acceptance destroys active work without blocking the next request', { timeout: 5000 }, async t => {
  const f = await fixture((req, res) => { if (req.url === '/next') res.end('ok'); }, { maxConnecting: 1 });
  const observed = captureRequests();
  try {
    const controller = new AbortController();
    const arrived = once(f.server, 'request', { signal: t.signal });
    const cancelled = f.request('/accepted', { signal: controller.signal });
    const rejection = assert.rejects(cancelled, /synthetic accepted cancellation/);
    await arrived;
    controller.abort(new Error('synthetic accepted cancellation'));
    assert.equal(observed.requests[0].destroyed, true);
    await rejection;
    assert.equal(await (await f.request('/next')).text(), 'ok');
    assert.deepEqual(observed.paths, ['/accepted', '/next']);
  } finally { await f.cleanup(); observed.restore(); }
});
