import express from 'express';
import { UserStore } from './store.mjs';
import { createReadStream } from 'node:fs';
import { aggregateCommunityPopularity, COMMUNITY_WINDOW_DAYS, COMMUNITY_MIN_ACCOUNTS } from './community-popularity.mjs';

const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

async function readCommunityLibraries(filename) {
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of createReadStream(filename)) {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) throw new RangeError('Community snapshot limit exceeded.');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const doc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (doc?.version !== 1 || !object(doc.users)) throw new TypeError('Invalid community snapshot.');
  return doc.users;
}
const date = (value) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

// Never persist core authentication, stream URLs, add-on credentials or arbitrary hints.
export function cleanLibraryItem(value) {
  if (
    !object(value) ||
    typeof value._id !== 'string' ||
    !/^[\w:.-]{1,256}$/.test(value._id) ||
    ['__proto__', 'constructor', 'prototype'].includes(value._id)
  )
    throw Object.assign(Error('Invalid library item.'), { status: 400 });
  const item = {
    _id: value._id,
    name: text(value.name, 500),
    type: text(value.type, 40),
    poster: null,
    posterShape: ['poster', 'square', 'landscape'].includes(value.posterShape)
      ? value.posterShape
      : 'poster',
    removed: value.removed === true,
    temp: value.temp === true,
    _ctime: date(value._ctime) || new Date(0).toISOString(),
    _mtime: date(value._mtime) || new Date(0).toISOString(),
    state: {},
    behaviorHints: {},
  };
  try {
    const url = new URL(value.poster);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash)
      item.poster = url.href.slice(0, 2000);
  } catch {
    /* Missing artwork is valid. */
  }
  const state = object(value.state) ? value.state : {};
  for (const key of [
    'timeWatched',
    'timeOffset',
    'overallTimeWatched',
    'timesWatched',
    'flaggedWatched',
    'duration',
  ])
    item.state[key] = Number.isFinite(state[key])
      ? Math.max(0, Math.min(state[key], Number.MAX_SAFE_INTEGER))
      : 0;
  for (const key of ['lastWatched', 'lastVidReleased']) item.state[key] = date(state[key]);
  item.state.video_id = text(state.video_id, 256);
  item.state.watched = typeof state.watched === 'string' ? state.watched.slice(0, 32000) : null;
  item.state.noNotif = state.noNotif === true;
  const hints = value.behaviorHints;
  if (typeof hints?.defaultVideoId === 'string' && /^[\w:.-]{1,256}$/.test(hints.defaultVideoId))
    item.behaviorHints.defaultVideoId = hints.defaultVideoId;
  return item;
}

export function mountAccountLibrary(app, { requireAuth, originCheck, filename, readContributors }) {
  const store = new UserStore(filename, {
    validKey: (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
  });
  app.get('/account/community-popular', requireAuth, async (_req, res) => {
    let items;
    try {
      // Limit bytes on the opened snapshot, including during concurrent atomic replacement.
      const libraries = await readCommunityLibraries(filename);
      const contributors = await readContributors();
      items = aggregateCommunityPopularity(libraries, contributors);
    }
    catch (error) {
      if (error instanceof RangeError || error instanceof TypeError || error instanceof SyntaxError)
        return res.status(503).json({ message: 'Community picks are temporarily unavailable.' });
      throw error;
    }
    res.set('Cache-Control', 'no-store');
    res.json({ items, windowDays: COMMUNITY_WINDOW_DAYS, minimumAccounts: COMMUNITY_MIN_ACCOUNTS });
  });
  app.get('/account/library', requireAuth, async (req, res) => {
    const saved = await store.get(req.auth.accountId);
    res.json({
      accountId: req.auth.accountId,
      items: saved?.items || {},
      updatedAt: saved?.updatedAt || null,
    });
  });
  app.post(
    '/account/library',
    requireAuth,
    originCheck,
    express.json({ limit: '2mb' }),
    async (req, res) => {
      if (req.headers['x-streamio-account'] !== req.auth.accountId)
        return res.status(409).json({ message: 'Your account changed. Reload to continue.' });
      if (!Array.isArray(req.body?.items) || req.body.items.length > 1000)
        return res.status(400).json({ message: 'Invalid library update.' });
      const incoming = req.body.items.map(cleanLibraryItem);
      await store.update(req.auth.accountId, (previous) => {
        const items = { ...(previous?.items || {}) };
        for (const item of incoming) {
          const existing = items[item._id];
          // A retry of the same update must not restore a removed title.
          const delta = existing ? Date.parse(item._mtime) - Date.parse(existing._mtime) : 1;
          if (delta > 0 || (delta === 0 && (!existing.removed || item.removed)))
            items[item._id] = item;
        }
        if (
          Object.keys(items).length > 10000 ||
          Buffer.byteLength(JSON.stringify(items)) > 8 * 1024 * 1024
        )
          throw Object.assign(Error('The library storage limit has been reached.'), {
            status: 413,
          });
        return { items, updatedAt: new Date().toISOString() };
      });
      res.status(204).end();
    },
  );
}
