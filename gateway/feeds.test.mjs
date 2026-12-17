import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountFeeds } from './feeds.mjs';

async function fixture(options = {}) {
  const calls = [];
  const app = express();
  mountFeeds(app, {
    requireAuth(req, res, next) {
      const user = req.headers['x-test-user'];
      if (!user) return res.status(401).json({ error: 'Sign in.' });
      req.auth = { username: user };
      next();
    },
    originCheck(req, res, next) {
      if (req.headers.origin !== 'https://sahilo.example') return res.sendStatus(403);
      next();
    },
    owners: new Set(['owner']),
    newsReader: {
      async read(filter) {
        if (filter.category === 'invalid')
          throw Object.assign(new Error('private'), { code: 'invalid_filter' });
        return { feeds: [], items: [], errors: [], filter };
      },
    },
    torboxManager: Object.fromEntries(
      ['list', 'items', 'add', 'modify', 'control'].map((method) => [
        method,
        async (...args) => {
          calls.push([method, ...args]);
          if (options.failure) throw new Error('secret-private-feed-url');
          return { ok: true };
        },
      ]),
    ),
  });
  app.use((error, _req, res, _next) => res.status(error.status || 500).send('Invalid request.'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    calls,
    request(route, args = {}) {
      return fetch(`http://127.0.0.1:${server.address().port}${route}`, {
        redirect: 'manual',
        ...args,
      });
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
const owner = { 'x-test-user': 'owner' },
  viewer = { 'x-test-user': 'viewer' };
const post = (user, body, origin = 'https://sahilo.example') => ({
  method: 'POST',
  headers: { ...user, Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('RSS pages and API require sign-in; viewers read news but cannot read or mutate provider feeds', async () => {
  const f = await fixture();
  try {
    for (const path of ['/feeds/', '/feeds/app.js', '/feeds/api/news', '/rss'])
      assert.equal((await f.request(path)).status, 401);
    const news = await f.request('/feeds/api/news', { headers: viewer });
    assert.equal(news.status, 200);
    assert.equal(news.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await (await f.request('/feeds/api/session', { headers: viewer })).json(), {
      owner: false,
    });
    for (const path of ['/feeds/api/torbox', '/feeds/api/torbox/7/items'])
      assert.equal((await f.request(path, { headers: viewer })).status, 403);
    for (const path of [
      '/feeds/api/torbox',
      '/feeds/api/torbox/7/settings',
      '/feeds/api/torbox/7/control',
    ])
      assert.equal((await f.request(path, post(viewer, {}))).status, 403);
    assert.equal(f.calls.length, 0);
  } finally {
    await f.close();
  }
});

test('owner mutations retain account scope and reject cross-origin, malformed or oversized requests', async () => {
  const f = await fixture();
  try {
    for (const origin of ['', 'https://evil.example'])
      assert.equal((await f.request('/feeds/api/torbox', post(owner, {}, origin))).status, 403);
    assert.equal(
      (await f.request('/feeds/api/torbox', { ...post(owner, {}), body: '{broken' })).status,
      400,
    );
    assert.equal(
      (await f.request('/feeds/api/torbox', post(owner, { url: 'x'.repeat(5000) }))).status,
      413,
    );
    assert.equal(f.calls.length, 0);
    assert.equal(
      (await f.request('/feeds/api/torbox/7/control', post(owner, { operation: 'pause' }))).status,
      200,
    );
    assert.deepEqual(f.calls, [['control', 'owner', '7', 'pause']]);
    for (let i = 0; i < 11; i++)
      assert.equal(
        (await f.request('/feeds/api/torbox', post(owner, { name: 'Test' }))).status,
        200,
      );
    assert.equal((await f.request('/feeds/api/torbox', post(owner, {}))).status, 429);
  } finally {
    await f.close();
  }
});

test('provider errors are sanitized and invalid news filters return 400', async () => {
  const f = await fixture({ failure: true });
  try {
    const response = await f.request('/feeds/api/torbox', { headers: owner });
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /secret-private/);
    assert.equal(
      (await f.request('/feeds/api/news?category=invalid', { headers: viewer })).status,
      400,
    );
  } finally {
    await f.close();
  }
});

test('standalone assets are authenticated, no-store and locked to same-origin scripts', async () => {
  const f = await fixture();
  try {
    const response = await f.request('/feeds/', { headers: owner });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(await response.text(), /Keep up/);
    assert.equal((await f.request('/feeds/app.js', { headers: owner })).status, 200);
    assert.equal((await f.request('/feeds/api/missing', { headers: owner })).status, 404);
    const redirect = await f.request('/feeds', { headers: owner });
    assert.equal(redirect.status, 303);
    assert.equal(redirect.headers.get('location'), '/feeds/');
    assert.equal((await f.request('/rss', { headers: owner })).headers.get('location'), '/feeds/');
  } finally {
    await f.close();
  }
});
