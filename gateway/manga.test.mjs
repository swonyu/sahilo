// Route/security tests use a deterministic injected catalogue. Provider tests live in manga-catalog.test.mjs.
import test from 'node:test';
import { createHash } from 'node:crypto';
const account = value => createHash('sha256').update(value).digest('hex');
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtemp, rm, readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mountManga, safeReferenceLink } from './manga.mjs';
import { CatalogError, PROVIDERS } from './integrations/manga-catalog.mjs';
const ORIGIN = 'https://sahilo.example';
function fakeCatalog({ fail = false } = {}) {
  const calls = [];
  const item = id => ({ id, title: `English ${id.slice(3)}`, source: 'mangaupdates', readerAllowed: false, reading: [] });
  return {
    calls,
    async home(options) { calls.push(options); if (fail) throw new CatalogError('provider_failed'); return { trending: [item('mu-1')], popular: [], newReleases: [], genres: ['Action'], source: 'mangaupdates' }; },
    async search(options) { calls.push(options); return { items: options.query === 'nothing' ? [] : [item('mu-10')], page: options.page, hasNextPage: options.page < 2, source: 'mangaupdates' }; },
    async title(id) { calls.push(id); if (['mu-404','mu-666'].includes(id) || !/^mu-[1-9]\d*$/.test(id)) throw new CatalogError('not_found',404); return { item: item(id) }; },
    async titles(ids) { calls.push(ids); return { items: ids.filter(id=>id.startsWith('mu-')).map(item) }; },
  };
}
async function start({ fake = fakeCatalog() } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'manga-'));
  const app = express();
  app.use((req, _res, next) => {
    const user = req.headers['x-test-user'];
    req.auth = user ? { username: user, accountId: req.headers['x-test-account'] || account(user) } : null;
    next();
  });
  const requireAuth = (req, res, next) =>
    req.auth ? next() : res.status(401).send('Sign in required.');
  const originCheck = (req, res, next) =>
    req.headers.origin === ORIGIN ? next() : res.status(403).send('Request origin rejected.');
  const catalog = fake;
  mountManga(app, {
    requireAuth,
    originCheck,
    owners: new Set(['owner']),
    dataDirectory: dir,
    catalog,
  });
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: 'Invalid request.' }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { user = 'viewer', identity, body, origin = ORIGIN } = {}) => {
    const response = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(user ? { 'x-test-user': user } : {}),
        ...(identity ? { 'x-test-account': account(identity) } : {}),
        ...(origin ? { origin } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const type = response.headers.get('content-type') || '';
    return {
      status: response.status,
      headers: response.headers,
      body: type.includes('json') ? await response.json() : await response.text(),
    };
  };
  return {
    call,
    dir,
    fake,
    close: async () => {
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('authentication, strict CSP, source session and open-license starter are honest', async () => {
  const ctx = await start();
  try {
    assert.equal((await ctx.call('GET','/manga/api/home',{user:null})).status,401);
    assert.equal((await ctx.call('GET','/manga/',{user:null})).status,401);
    const page = await ctx.call('GET','/manga/');
    assert.equal(page.status,200);
    assert.match(page.headers.get('content-security-policy'),/img-src 'self' data: https:\/\/cdn\.mangaupdates\.com https:\/\/covers\.openlibrary\.org https:\/\/ax1\.taddy\.org https:\/\/ay1\.taddy\.org;/);
    assert.doesNotMatch(page.headers.get('content-security-policy'),/anilist/);
    assert.equal(page.headers.get('cache-control'),'no-store');
    assert.equal((await ctx.call('GET','/manga')).status,303);
    const session = await ctx.call('GET','/manga/api/session');
    assert.equal(session.body.providers[0].id,'mangaupdates');
    assert.match(session.body.downloadScope,/^[a-f0-9]{64}$/);
    const other=await ctx.call('GET','/manga/api/session',{user:'other'});assert.notEqual(other.body.downloadScope,session.body.downloadScope);
    const renamed=await ctx.call('GET','/manga/api/session',{user:'renamed',identity:'viewer'});assert.equal(renamed.body.downloadScope,session.body.downloadScope);
    assert.equal(session.body.readingSources[0].mode,'external');
    assert.equal((await ctx.call('GET','/manga/api/reader/status')).body.available,true);
  } finally { await ctx.close(); }
});
test('source-specific search validates filters and permits unfiltered browsing', async () => {
  const ctx = await start();
  try {
    for (const url of [
      '/manga/api/search?q='+ 'x'.repeat(101), '/manga/api/search?q=%00',
      '/manga/api/search?source=anilist', '/manga/api/search?source=__proto__',
      '/manga/api/search?sort=invalid', '/manga/api/search?kind=invalid',
      '/manga/api/search?status=ongoing', '/manga/api/search?genre=invalid',
      '/manga/api/search?page=0', '/manga/api/search?page=51', '/manga/api/search?q=a&q=b',
      '/manga/api/home?source=unknown',
    ]) assert.equal((await ctx.call('GET',url)).status,400,url);
    assert.equal((await ctx.call('GET','/manga/api/search')).status,200);
    assert.equal((await ctx.call('GET','/manga/api/search?q=')).status,200);
    assert.equal((await ctx.call('GET','/manga/api/search?q=nothing')).body.items.length,0);
    const got = await ctx.call('GET','/manga/api/search?source=mangaupdates&q=One%20Piece&genre=Action&sort=title&kind=Manga&status=completed&page=2');
    assert.equal(got.status,200);
    assert.deepEqual(ctx.fake.calls.at(-1),{source:'mangaupdates',query:'One Piece',genre:'Action',sort:'title',kind:'Manga',status:'completed',page:2});
  } finally { await ctx.close(); }
});
test('catalogue errors and malformed or old detail ids are safe', async () => {
  const ctx = await start({fake:fakeCatalog({fail:true})});
  try {
    const down=await ctx.call('GET','/manga/api/home'); assert.equal(down.status,503); assert.equal(down.body.code,'provider_failed');
    for (const id of ['mu-404','mu-666','al-1','kt-1','..%2F..%2Fetc']) assert.equal((await ctx.call('GET','/manga/api/title/'+id)).status,404);
    const got=await ctx.call('GET','/manga/api/title/mu-5');assert.equal(got.status,200);assert.equal(got.body.inLibrary,false);
  } finally { await ctx.close(); }
});
test('search defaults persist per stable account, validate and require same origin', async () => {
  const ctx = await start();
  try {
    const defaults={...PROVIDERS.mangaupdates.defaults,query:'ون بيس',genre:'Action',sort:'title',kind:'Manga',status:'completed'};
    const payload={source:'mangaupdates',defaults,makeDefault:true};
    assert.equal((await ctx.call('POST','/manga/api/preferences',{body:payload,origin:null})).status,403);
    assert.equal((await ctx.call('POST','/manga/api/preferences',{body:payload,user:null})).status,401);
    for (const body of [{...payload,source:'__proto__'},{...payload,source:'anilist'},{...payload,makeDefault:'yes'},{...payload,defaults:{query:'x'.repeat(101)}},{...payload,defaults:{password:'secret'}},{...payload,defaults:[]}]) assert.equal((await ctx.call('POST','/manga/api/preferences',{body})).status,400);
    const saved=await ctx.call('POST','/manga/api/preferences',{body:payload,identity:'original'});assert.equal(saved.status,200);assert.deepEqual(saved.body.sources.mangaupdates,defaults);
    assert.deepEqual((await ctx.call('GET','/manga/api/preferences',{user:'renamed',identity:'original'})).body.sources.mangaupdates,defaults);
    assert.equal((await ctx.call('GET','/manga/api/preferences',{identity:'replacement'})).body.sources.mangaupdates.query,'');
    const file=path.join(ctx.dir,'manga','preferences.json');assert.equal((await stat(file)).mode&0o777,0o600);
    const stored=JSON.parse(await readFile(file,'utf8'));assert.deepEqual(Object.keys(stored.users),[account('original')]);
    assert.equal((await ctx.call('POST','/manga/api/preferences',{body:{source:'mangaupdates',defaults:PROVIDERS.mangaupdates.defaults},identity:'original'})).body.sources.mangaupdates.query,'');
  } finally { await ctx.close(); }
});
test('legacy saved ids remain visible as unavailable and can be removed without fetching AniList', async () => {
  const ctx=await start();
  try {
    await mkdir(path.join(ctx.dir,'manga'),{recursive:true});
    await writeFile(path.join(ctx.dir,'manga','library.json'),JSON.stringify({users:{[account('viewer')]:{items:[{id:'al-1',addedAt:'2026-11-09'}]}}}));
    const listed=(await ctx.call('GET','/manga/api/library')).body;assert.equal(listed.total,1);assert.equal(listed.items[0].item,null);
    assert.equal((await ctx.call('POST','/manga/api/library',{body:{id:'al-1',action:'add'}})).status,400);
    assert.equal((await ctx.call('POST','/manga/api/library',{body:{id:'al-1',action:'remove'}})).body.changed,true);
  } finally { await ctx.close(); }
});
test('library: per account, ids only, existing titles only, no duplicates, origin-checked', async () => {
  const ctx = await start();
  try {
    assert.equal(
      (
        await ctx.call('POST', '/manga/api/library', {
          origin: 'https://evil.example',
          body: { id: 'mu-5', action: 'add' },
        })
      ).status,
      403,
    );
    assert.equal(
      (await ctx.call('POST', '/manga/api/library', { body: { id: 'mu-404', action: 'add' } }))
        .status,
      404,
      'missing titles cannot be added',
    );
    assert.equal(
      (await ctx.call('POST', '/manga/api/library', { body: { id: '../x', action: 'add' } }))
        .status,
      400,
    );
    assert.equal(
      (await ctx.call('POST', '/manga/api/library', { body: { id: 'mu-5', action: 'delete-all' } }))
        .status,
      400,
    );
    assert.deepEqual(
      (await ctx.call('POST', '/manga/api/library', { body: { id: 'mu-5', action: 'add' } })).body,
      { inLibrary: true, changed: true },
    );
    assert.deepEqual(
      (await ctx.call('POST', '/manga/api/library', { body: { id: 'mu-5', action: 'add' } })).body,
      { inLibrary: true, changed: false },
    );
    await Promise.all(
      ['mu-6', 'mu-7', 'mu-6', 'mu-7'].map((id) =>
        ctx.call('POST', '/manga/api/library', { body: { id, action: 'add' } }),
      ),
    );
    const mine = (await ctx.call('GET', '/manga/api/library')).body;
    assert.equal(mine.total, 3);
    assert.deepEqual(mine.items.map((e) => e.item.title).sort(), [
      'English 5',
      'English 6',
      'English 7',
    ]);
    assert.equal(
      (await ctx.call('GET', '/manga/api/library', { user: 'other' })).body.total,
      0,
      'libraries are private',
    );
    assert.equal((await ctx.call('GET', '/manga/api/title/mu-5')).body.inLibrary, true);
    const stored = JSON.parse(await readFile(path.join(ctx.dir, 'manga', 'library.json'), 'utf8'));
    assert.deepEqual(
      Object.keys(stored.users[account('viewer')].items[0]).sort(),
      ['addedAt', 'id'],
      'no reading history or titles stored',
    );
    assert.equal((await stat(path.join(ctx.dir, 'manga', 'library.json'))).mode & 0o777, 0o600);
    assert.equal(
      (await ctx.call('POST', '/manga/api/library', { body: { id: 'mu-5', action: 'remove' } }))
        .body.inLibrary,
      false,
    );
  } finally {
    await ctx.close();
  }
});

test('request links cannot point at internal services and are never fetched', async () => {
  for (const bad of [
    'http://example.org/x',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://10.0.0.1/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://localhost/',
    'https://gateway/',
    'https://server:11470/',
    'https://intranet.local/',
    'https://user:pass@example.org/',
    'https://example.org:8080/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://a.internal/',
    `https://example.org/${'x'.repeat(600)}`,
  ]) {
    assert.equal(safeReferenceLink(bad).ok, false, bad);
  }
  assert.deepEqual(safeReferenceLink('https://www.viz.com/manga'), {
    ok: true,
    link: 'https://www.viz.com/manga',
  });
  assert.deepEqual(safeReferenceLink(''), { ok: true, link: null });
});

test('requests: validation, duplicates merge, status flow, owner-only management, rate limit', async () => {
  const ctx = await start();
  try {
    const before = ctx.fake.calls.length;
    assert.equal(
      (await ctx.call('POST', '/manga/api/requests', { body: { title: 'x' } })).status,
      400,
    );
    assert.equal(
      (
        await ctx.call('POST', '/manga/api/requests', {
          body: { title: 'Real Title', link: 'https://127.0.0.1/admin' },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await ctx.call('POST', '/manga/api/requests', {
          origin: null,
          body: { title: 'Real Title' },
        })
      ).status,
      403,
    );
    const first = await ctx.call('POST', '/manga/api/requests', {
      body: { title: 'The Missing  Manga', note: 'By someone', link: 'https://www.viz.com/x' },
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.request.status, 'pending');
    assert.equal(ctx.fake.calls.length, before, 'submitting a link makes no outbound request');
    const again = await ctx.call('POST', '/manga/api/requests', {
      body: { title: 'the missing manga!' },
    });
    assert.deepEqual(
      [again.status, again.body.duplicate, again.body.alreadyMine],
      [200, true, true],
    );
    const other = await ctx.call('POST', '/manga/api/requests', {
      user: 'friend',
      body: { title: 'THE MISSING MANGA' },
    });
    assert.deepEqual([other.body.duplicate, other.body.request.supporters], [true, 2]);
    const viewerList = (await ctx.call('GET', '/manga/api/requests')).body.requests;
    assert.equal(viewerList.length, 1);
    assert.equal(viewerList[0].requesters, undefined, 'viewers do not see who else asked');
    assert.equal(viewerList[0].link, undefined);
    assert.equal(
      (await ctx.call('GET', '/manga/api/requests', { user: 'stranger' })).body.requests.length,
      0,
    );
    const id = first.body.request.id;
    assert.equal(
      (
        await ctx.call('POST', `/manga/api/requests/${id}/status`, {
          body: { status: 'available', catalogId: 'mu-5' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await ctx.call('POST', `/manga/api/requests/${id}/status`, {
          user: 'owner',
          body: { status: 'available' },
        })
      ).status,
      400,
      'available needs a catalogue title',
    );
    assert.equal(
      (
        await ctx.call('POST', `/manga/api/requests/${id}/status`, {
          user: 'owner',
          body: { status: 'done' },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await ctx.call('POST', `/manga/api/requests/${id}/status`, {
          user: 'owner',
          body: { status: 'available', catalogId: 'mu-404' },
        })
      ).status,
      404,
    );
    const done = await ctx.call('POST', `/manga/api/requests/${id}/status`, {
      user: 'owner',
      body: { status: 'available', catalogId: 'mu-5' },
    });
    assert.deepEqual(
      [done.status, done.body.request.status, done.body.request.catalogId],
      [200, 'available', 'mu-5'],
    );
    assert.equal(
      (await ctx.call('GET', '/manga/api/requests')).body.requests[0].status,
      'available',
      'requester sees the new status',
    );
    const ownerView = (await ctx.call('GET', '/manga/api/requests', { user: 'owner' })).body
      .requests[0];
    assert.equal(ownerView.requesters, undefined, 'unnecessary account identities are not exposed');
    for (let i = 0; i < 10; i += 1)
      await ctx.call('POST', '/manga/api/requests', {
        user: 'spammer',
        body: { title: `Spam title ${i}` },
      });
    assert.equal(
      (
        await ctx.call('POST', '/manga/api/requests', {
          user: 'spammer',
          body: { title: 'Spam title 11' },
        })
      ).status,
      429,
    );
  } finally {
    await ctx.close();
  }
});


test('parallel title requests cannot bypass the daily quota and quota is persisted', async () => {
  const ctx = await start();
  try {
    const results = await Promise.all(Array.from({ length: 15 }, (_, n) => ctx.call('POST', '/manga/api/requests', { body: { title: `Parallel title ${n}` } })));
    assert.equal(results.filter(r => r.status === 201).length, 10);
    assert.equal(results.filter(r => r.status === 429).length, 5);
    const stored = JSON.parse(await readFile(path.join(ctx.dir, 'manga', 'requests.json'), 'utf8'));
    assert.equal(stored.quotas[account('viewer')].length, 10);
  } finally { await ctx.close(); }
});

test('saved manga and requests follow stable identity, not a renamed or recycled username', async () => {
  const ctx = await start();
  try {
    assert.equal((await ctx.call('POST', '/manga/api/library', { identity: 'originmu-account', body: { id: 'mu-5', action: 'add' } })).status, 200);
    assert.equal((await ctx.call('POST', '/manga/api/requests', { identity: 'originmu-account', body: { title: 'Private manga request' } })).status, 201);
    assert.equal((await ctx.call('GET', '/manga/api/library', { user: 'renamed', identity: 'originmu-account' })).body.total, 1);
    assert.equal((await ctx.call('GET', '/manga/api/requests', { user: 'renamed', identity: 'originmu-account' })).body.requests.length, 1);
    assert.equal((await ctx.call('GET', '/manga/api/library', { identity: 'replacement-account' })).body.total, 0);
    assert.equal((await ctx.call('GET', '/manga/api/requests', { identity: 'replacement-account' })).body.requests.length, 0);
  } finally { await ctx.close(); }
});
