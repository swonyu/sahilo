// Manga section: source-aware catalogue browsing (MangaUpdates metadata), a personal library and title requests.
// Library entries store only a catalogue id and the date added, keyed by stable account identity.
// Reader resume is an additive per-account overlay over the separate authorized reader.
// Never key private data by a renameable/reusable username.
// Request links are validated and stored as text for the owner; the server never fetches them.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import {
  createMangaCatalog,
  CatalogError,
  normalizeTitle,
  PROVIDERS,
  validateSearchOptions,
  MAX_TITLE_BATCH,
} from './integrations/manga-catalog.mjs';

import { READING_SOURCES } from './integrations/manga-reading-sources.mjs';
import { mountMangaReader } from './integrations/manga-reader.mjs';
import { createReaderProgress } from './integrations/manga-reader-progress.mjs';
import { createOpenComicReader } from './integrations/open-comic-reader.mjs';
import { createConnectedMangaReader } from './integrations/manga-connected-readers.mjs';
import { createMangaDexReader } from './integrations/manga-mangadex-reader.mjs';
import { createMangaSourceRegistry } from './integrations/manga-source-registry.mjs';
import { MangaPublicFeedError, TADDY_MEDIA_ORIGINS, TADDY_POLICY_URL, TADDY_RIGHTS_URL } from './integrations/manga-public-feeds.mjs';

const LIBRARY_LIMIT = 500;
const REQUESTS_PER_DAY = 10;
const STATUSES = ['pending', 'searching', 'available', 'unavailable', 'declined'];
const ID = /^mu-[1-9]\d{0,18}$/;
const LEGACY_ID = /^al-\d{1,9}$/;
const DEFAULT_SOURCE = 'mangaupdates';

const text = (value, min, max) =>
  typeof value === 'string' &&
  !/[^\x20-\x7e\x80-\uffff]/.test(value) &&
  value.trim().length >= min &&
  value.length <= max
    ? value.replace(/\s+/g, ' ').trim()
    : null;

// A reference link for the owner to read. Rejects anything that could name an internal service.
export function safeReferenceLink(value) {
  if (value === undefined || value === null || value === '') return { ok: true, link: null };
  if (typeof value !== 'string' || value.length > 500) return { ok: false };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return { ok: false };
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') || /^0x/i.test(host))
    return { ok: false };
  if (
    /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid|example)$/.test(host)
  )
    return { ok: false };
  if (
    /^(gateway|web|server|tunnel|streamio-mail)$/.test(host.split('.')[0]) &&
    !host.includes('.com')
  )
    return { ok: false };
  return { ok: true, link: url.href };
}

function createJsonStore(filename, empty) {
  let queue = Promise.resolve();
  const read = async () => {
    try {
      const content = await readFile(filename, 'utf8');
      if (content.length > 8 * 1024 * 1024) throw Error('too large');
      return JSON.parse(content);
    } catch (error) {
      if (error.code === 'ENOENT') return structuredClone(empty);
      throw error;
    }
  };
  const write = async (value) => {
    await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
    const temporary = `${filename}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await rename(temporary, filename);
  };
  return {
    read,
    update(change) {
      const run = queue.then(async () => {
        const value = await read();
        const result = await change(value);
        await write(value);
        return result;
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

const publicRequest = (entry, username) => ({
  id: entry.id,
  title: entry.title,
  status: entry.status,
  catalogId: entry.catalogId || null,
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
  supporters: entry.requesters.length,
  mine: entry.requesters.includes(username),
});

export function mountManga(
  app,
  {
    requireAuth,
    originCheck,
    owners,
    dataDirectory,
    catalog = createMangaCatalog(),
    reader,
    privateReader,
    mangadexReaders,
    mangadexFetch,
    mangadexDiagnostic,
    publicFeeds,
    now = () => Date.now(),
  },
) {
  const library = createJsonStore(path.join(dataDirectory, 'manga', 'library.json'), { users: {} });
  const requests = createJsonStore(path.join(dataDirectory, 'manga', 'requests.json'), {
    requests: [], quotas: {},
  });
  const preferences = createJsonStore(path.join(dataDirectory, 'manga', 'preferences.json'), { users: {} });
  const registry = createMangaSourceRegistry({ dataDirectory, now, feeds: publicFeeds });
  const removals = createJsonStore(path.join(dataDirectory, 'manga', 'mangadex-removals.json'), { entries: [] });
  const validRemoval = entry => entry && !Array.isArray(entry) &&
    Object.keys(entry).sort().join(',') === 'id,kind,language' &&
    ['manga', 'chapter', 'group'].includes(entry.kind) && ['all', 'en', 'ar'].includes(entry.language) &&
    typeof entry.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.id);
  const readRemovals = async () => {
    const value = await removals.read();
    if (!Array.isArray(value.entries) || value.entries.length > 2000 || !value.entries.every(validRemoval))
      throw Error('Invalid source removal policy.');
    return value;
  };
  const isBlocked = async ({ mangaId, chapterId, groupIds = [], language }) => {
    // Current provider metadata records an English translation takedown. A stray
    // hosted entry does not override it; no API or owner control can bypass this.
    if (language === 'en' && mangaId === 'a1c7c817-4e59-43b7-9365-09675a149a6f') return true;
    return (await readRemovals()).entries.some(entry => (entry.language === 'all' || entry.language === language) &&
      (entry.kind === 'manga' ? entry.id === mangaId : entry.kind === 'chapter' ? entry.id === chapterId : groupIds.includes(entry.id)));
  };
  // Real public delivery remains diagnostic-only until required report acceptance clears review.
  // Explicit trusted reader injection is retained for isolated fixtures and lifecycle tests.
  const dexReaders = mangadexReaders ?? (mangadexDiagnostic === true
    ? ['en', 'ar'].map(language => createMangaDexReader({ language, isBlocked, now, fetchImpl: mangadexFetch })) : []);
  const activeReader = reader ?? createOpenComicReader({ dataDirectory });
  const connectedReader = createConnectedMangaReader({ dataDirectory, now, privateReader, mangadexReaders: dexReaders, registry,
    local: createReaderProgress({ reader: activeReader, dataDirectory,
      source: activeReader.progressScope || (reader ? 'injected-reader-v1' : 'open-comic-library'), now }),
  });
  const identity = req => req.auth.accountId;
  const isOwner = (req) => owners.has(req.auth.username);

  const fail = (res, error) => {
    if (error instanceof CatalogError) {
      if (error.status === 400) return res.status(400).json({ error: 'Check the source, search and filters, then try again.' });
      if (error.status === 404)
        return res.status(404).json({ error: 'That title is not in the catalogue.' });
      if (error.status === 429)
        return res
          .status(503)
          .json({
            error: 'The manga catalogue is busy. Try again in a minute.',
            code: 'provider_busy',
          });
      return res
        .status(503)
        .json({
          error: 'The manga catalogue is unavailable right now. Try again shortly.',
          code: 'provider_failed',
        });
    }
    if (error instanceof MangaPublicFeedError || error?.code === 'source_busy')
      return res.status(error.status).json({ code: error.code, error: error.message });
    if (error?.code === 'source_rate_limited') res.set('Retry-After', '600');
    if (error?.status && error.status < 500)
      return res.status(error.status).json({ ...(error.code ? { code: error.code } : {}), error: error.message });
    return res.status(503).json({ error: 'Something went wrong. Try again shortly.' });
  };
  const run = (fn) => async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (error) {
      fail(res, error);
    }
  };
  const bad = (message, status = 400) => Object.assign(new Error(message), { status });
  const mutation = [originCheck, express.json({ limit: '2kb', strict: true })];

  app.get('/manga', requireAuth, (req, res, next) =>
    req.path.endsWith('/') ? next() : res.redirect(303, '/manga/'),
  );
  app.use('/manga', requireAuth, (req, res, next) => {
    if (!/^[a-f0-9]{64}$/.test(identity(req) || '')) return res.status(403).json({ error: 'Account identity unavailable. Sign in again.' });
    const nativeReaderRequest = /^\/api\/reader\/books\/[^/]+\/(?:pages\/[^/]+|download)$/.test(req.path);
    const expectedAccount = req.get('X-Streamio-Account') ?? (nativeReaderRequest ? req.query.account : undefined);
    if (expectedAccount !== undefined && expectedAccount !== identity(req))
      return res.status(409).json({ code: 'account_changed', error: 'Your signed-in account changed. Reopen Manga.' });
    // Only the authenticated, exact embedded HTML document may appear inside the app shell.
    // Assets, API responses, standalone/index.html pages and all other routes stay unframeable.
    const embeddedDocument = req.method === 'GET' && req.path === '/' && req.query.embed === '1';
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': embeddedDocument ? 'SAMEORIGIN' : 'DENY',
      'Content-Security-Policy':
        `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: https://cdn.mangaupdates.com https://covers.openlibrary.org ${TADDY_MEDIA_ORIGINS.join(' ')}; frame-src 'self'; base-uri 'none'; frame-ancestors ${embeddedDocument ? "'self'" : "'none'"}; form-action 'self'`,
    });
    next();
  });

  function defaultsFor(source, values = {}) {
    if (!Object.hasOwn(PROVIDERS, source)) throw bad('Choose an available manga source.');
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw bad('Choose valid search defaults.');
    const keys = ['query', 'genre', 'sort', 'kind', 'status'];
    if (Object.keys(values).some(key => !keys.includes(key))) throw bad('Choose valid search defaults.');
    const checked = validateSearchOptions({ ...PROVIDERS[source].defaults, ...values, source, page: 1 });
    return Object.fromEntries(keys.map(key => [key, checked[key]]));
  }
  function publicPreferences(stored) {
    const sources = {};
    for (const source of Object.keys(PROVIDERS)) {
      try { sources[source] = defaultsFor(source, stored?.sources?.[source] || {}); }
      catch { sources[source] = defaultsFor(source); }
    }
    return { defaultSource: Object.hasOwn(PROVIDERS, stored?.defaultSource || '') ? stored.defaultSource : DEFAULT_SOURCE, sources };
  }
  app.get('/manga/api/session', (req, res) =>
    res.json({ owner: isOwner(req), accountId: identity(req), providers: Object.values(PROVIDERS), downloadScope: createHash('sha256').update(`manga-downloads-v1:${identity(req)}`).digest('hex'), readingSources: READING_SOURCES,
      publicReadingSources: true, privateReader: connectedReader.hasPrivate(identity(req)), mangadexSources: connectedReader.mangadexSources }),
  );
  app.get('/manga/api/preferences', run(async req =>
    publicPreferences((await preferences.read()).users[identity(req)]),
  ));
  app.post('/manga/api/preferences', ...mutation, run(async req => {
    const { source, defaults, makeDefault = false } = req.body || {};
    if (typeof source !== 'string' || typeof makeDefault !== 'boolean') throw bad('Choose valid search defaults.');
    const checked = defaultsFor(source, defaults);
    return preferences.update(value => {
      const current = publicPreferences(value.users[identity(req)]);
      current.sources[source] = checked;
      if (makeDefault) current.defaultSource = source;
      value.users[identity(req)] = current;
      return current;
    });
  }));
  app.get('/manga/api/home', run(req => {
    const source = req.query.source ?? DEFAULT_SOURCE;
    validateSearchOptions({ source });
    return catalog.home({ source });
  }));
  app.get('/manga/api/search', run(req => {
    const options = validateSearchOptions({
      source: req.query.source ?? DEFAULT_SOURCE,
      query: req.query.q ?? '', genre: req.query.genre ?? '',
      sort: req.query.sort, kind: req.query.kind, status: req.query.status,
      page: req.query.page === undefined ? 1 : Number(req.query.page),
    });
    return catalog.search(options);
  }));
  app.get('/manga/api/covers', run(req => {
    if (typeof req.query.ids !== 'string' || req.query.ids.length > 200) throw bad('Choose valid catalogue titles.');
    const ids = req.query.ids.split(',');
    if (!ids.length || ids.length > 8 || ids.some(id => !ID.test(id))) throw bad('Choose valid catalogue titles.');
    return catalog.covers ? catalog.covers(ids) : { covers: {} };
  }));
  mountMangaReader(app, { reader: connectedReader, originCheck });
  const publicSourceRequest = (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))) return res.status(403).json({ error: 'Request origin rejected.' });
    if (req.method === 'GET' && req.get('origin')) return originCheck(req, res, next);
    next();
  };
  const publicSourceJson = (req, res, next) => {
    if (!req.is('application/json') || req.get('content-encoding')) return res.status(400).json({ error: 'Send a valid public source request.' });
    next();
  };
  app.get('/manga/api/sources/public', publicSourceRequest, run(async req => ({
    entries: await registry.list(), canRemove: isOwner(req), policyUrl: TADDY_POLICY_URL, licenseUrl: TADDY_RIGHTS_URL,
  })));
  app.post('/manga/api/sources/public', publicSourceRequest, originCheck, publicSourceJson,
    express.json({ limit: '512b', strict: true, inflate: false }), run(async (req, res) => {
      if (!req.body || Array.isArray(req.body) || Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, 'url'))
        throw bad('Send one supported public feed URL.');
      const result = await registry.add(identity(req), req.body.url);
      res.status(result.duplicate ? 200 : 201);
      return result;
    }));
  app.delete('/manga/api/sources/public/:id', publicSourceRequest, originCheck, run(req => {
    if (!isOwner(req)) throw bad('Only the site owner can remove shared sources.', 403);
    return registry.remove(req.params.id);
  }));
  app.get('/manga/api/sources/mangadex/removals', publicSourceRequest, run(async req => {
    if (!isOwner(req)) throw bad('Only the site owner can manage content removals.', 403);
    return readRemovals();
  }));
  app.post('/manga/api/sources/mangadex/removals', publicSourceRequest, originCheck, publicSourceJson,
    express.json({ limit: '512b', strict: true, inflate: false }), run(async req => {
      if (!isOwner(req)) throw bad('Only the site owner can manage content removals.', 403);
      if (!validRemoval(req.body)) throw bad('Choose a content type, language and valid MangaDex identifier.');
      await readRemovals();
      return removals.update(value => {
        if (!value.entries.some(entry => entry.kind === req.body.kind && entry.id === req.body.id && entry.language === req.body.language)) {
          if (value.entries.length >= 2000) throw bad('The content removal list is full.');
          value.entries.push({ kind: req.body.kind, id: req.body.id, language: req.body.language });
        }
        return value;
      });
    }));
  app.delete('/manga/api/sources/mangadex/removals/:kind/:id', publicSourceRequest, originCheck, run(async req => {
    if (!isOwner(req)) throw bad('Only the site owner can manage content removals.', 403);
    const entry = { kind: req.params.kind, id: req.params.id, language: req.query.language || 'all' };
    if (!validRemoval(entry)) throw bad('Choose a valid content removal entry.');
    await readRemovals();
    return removals.update(value => {
      value.entries = value.entries.filter(item => item.kind !== entry.kind || item.id !== entry.id || item.language !== entry.language);
      return value;
    });
  }));
  app.use('/manga/api/sources/mangadex', (error, _req, res, _next) =>
    res.status(error?.type === 'entity.too.large' ? 413 : 400).json({ error: 'Send a valid content removal request.' }));
  app.use('/manga/api/sources/public', (error, _req, res, _next) => {
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'The public source request is too large.' });
    return res.status(400).json({ error: 'Send a valid public source request.' });
  });
  app.get(
    '/manga/api/title/:id',
    run(async (req) => {
      if (!ID.test(req.params.id)) throw bad('That title is not in the catalogue.', 404);
      const { item, stale } = await catalog.title(req.params.id);
      const saved = (await library.read()).users[identity(req)]?.items || [];
      return {
        item,
        stale: Boolean(stale),
        inLibrary: saved.some((entry) => entry.id === item.id),
      };
    }),
  );

  // Library: ids only. Titles are looked up live so the list never becomes a copy of the provider's data.
  app.get(
    '/manga/api/library',
    run(async (req) => {
      const saved = (await library.read()).users[identity(req)]?.items || [];
      const page = req.query.page === undefined ? 1 : Number(req.query.page);
      if (!Number.isInteger(page) || page < 1 || page > Math.ceil(LIBRARY_LIMIT / MAX_TITLE_BATCH)) throw bad('Choose a valid page.');
      const slice = saved.slice((page - 1) * MAX_TITLE_BATCH, page * MAX_TITLE_BATCH);
      const { items, stale } = await catalog.titles(slice.map((entry) => entry.id));
      const byId = new Map(items.map((item) => [item.id, item]));
      return {
        total: saved.length,
        page,
        hasNextPage: page * MAX_TITLE_BATCH < saved.length,
        stale: Boolean(stale),
        items: slice.map(({ id, addedAt }) => ({ id, addedAt, item: byId.get(id) || null })),
      };
    }),
  );
  app.post(
    '/manga/api/library',
    ...mutation,
    run(async (req) => {
      const { id, action } = req.body || {};
      if (typeof id !== 'string' || !(ID.test(id) || (action === 'remove' && LEGACY_ID.test(id))) || !['add', 'remove'].includes(action))
        throw bad('Choose a catalogue title.');
      if (action === 'add') await catalog.title(id); // Only titles that exist in the catalogue can be added.
      return library.update((value) => {
        const user = (value.users[identity(req)] ??= { items: [] });
        const exists = user.items.some((entry) => entry.id === id);
        if (action === 'remove') {
          user.items = user.items.filter((entry) => entry.id !== id);
          return { inLibrary: false, changed: exists };
        }
        if (exists) return { inLibrary: true, changed: false };
        if (user.items.length >= LIBRARY_LIMIT)
          throw bad(`Your manga library is full (${LIBRARY_LIMIT} titles).`, 409);
        user.items.unshift({ id, addedAt: new Date(now()).toISOString() });
        return { inLibrary: true, changed: true };
      });
    }),
  );

  app.get(
    '/manga/api/requests',
    run(async (req) => {
      const all = (await requests.read()).requests;
      const visible = isOwner(req)
        ? all
        : all.filter((entry) => entry.requesters.includes(identity(req)));
      return {
        requests: visible.map((entry) => ({
          ...publicRequest(entry, identity(req)),
          ...(isOwner(req)
            ? { note: entry.note || null, link: entry.link || null }
            : {}),
        })),
      };
    }),
  );
  app.post(
    '/manga/api/requests',
    ...mutation,
    run(async (req, res) => {
      const title = text(req.body?.title, 2, 120);
      const note =
        req.body?.note === undefined || req.body?.note === '' ? null : text(req.body.note, 1, 300);
      const link = safeReferenceLink(req.body?.link);
      if (!title || (note === null && req.body?.note) || !link.ok)
        throw bad('Check the title, note and link. Links must be public https addresses.');
      const time = now();
      // Check and reserve the quota within the serialized store transaction. Persist it across restarts.
      const result = await requests.update((value) => {
        const id = identity(req);
        const quotas = (value.quotas ??= {});
        const recent = (quotas[id] || []).filter(stamp => time - stamp < 86_400_000);
        const consume = () => {
          if (recent.length >= REQUESTS_PER_DAY)
            throw bad('You have made the maximum number of requests today. Try again tomorrow.', 429);
          quotas[id] = [...recent, time];
        };
        const key = normalizeTitle(title);
        const existing = value.requests.find(
          (entry) => entry.key === key && entry.status !== 'declined',
        );
        if (existing) {
          const mine = existing.requesters.includes(id);
          if (!mine) { consume(); existing.requesters.push(id); }
          return {
            request: publicRequest(existing, id),
            duplicate: true,
            alreadyMine: mine,
          };
        }
        if (value.requests.length >= 2000)
          throw bad('The request list is full. Ask the owner to tidy it.', 409);
        consume();
        const stamp = new Date(time).toISOString();
        const entry = {
          id: randomBytes(8).toString('hex'),
          key,
          title,
          note,
          link: link.link,
          status: 'pending',
          catalogId: null,
          requesters: [id],
          createdAt: stamp,
          updatedAt: stamp,
        };
        value.requests.unshift(entry);
        return { request: publicRequest(entry, identity(req)), duplicate: false };
      });
      res.status(result.duplicate ? 200 : 201);
      return result;
    }),
  );
  app.post(
    '/manga/api/requests/:id/status',
    ...mutation,
    run(async (req) => {
      if (!isOwner(req)) throw bad('Only the owner can update requests.', 403);
      const { status, catalogId } = req.body || {};
      if (!/^[0-9a-f]{16}$/.test(req.params.id) || !STATUSES.includes(status))
        throw bad('Choose a valid status.');
      if (status === 'available') {
        if (!ID.test(catalogId)) throw bad('Link the catalogue title that is now available.');
        await catalog.title(catalogId);
      }
      return requests.update((value) => {
        const entry = value.requests.find((item) => item.id === req.params.id);
        if (!entry) throw bad('That request no longer exists.', 404);
        entry.status = status;
        entry.catalogId = status === 'available' ? catalogId : null;
        entry.updatedAt = new Date(now()).toISOString();
        return { request: publicRequest(entry, identity(req)) };
      });
    }),
  );

  app.use('/manga/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use(
    '/manga',
    express.static(fileURLToPath(new URL('./manga/', import.meta.url)), {
      dotfiles: 'deny',
      index: 'index.html',
      redirect: false,
      etag: false,
      lastModified: false,
    }),
  );
  app.use('/manga', (_req, res) => res.status(404).json({ error: 'Not found.' }));
  return {
    close() { for (const reader of dexReaders) reader.close?.(); },
    async settle() { await Promise.all(dexReaders.map(reader => reader.settle?.())); },
  };
}
