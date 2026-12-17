// Only canonical public feed IDs and ownership quotas are persisted here.
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { UserStore } from '../store.mjs';
import { createTaddyFeeds, MangaPublicFeedError, taddyFeedId, taddyFeedUrl, TADDY_UUID,
  TADDY_POLICY_URL, TADDY_RIGHTS_URL, TADDY_SOURCE } from './manga-public-feeds.mjs';

const ACCOUNT = /^[a-f0-9]{64}$/;
const KEY = 'public-feeds';
const MAX_FEEDS = 24;
const MAX_PER_ACCOUNT = 6;
const MAX_TOMBSTONES = 2048;
const MAX_FILE = 256 * 1024;
const MAX_ATTEMPTS = 6;
const MAX_RATE_KEYS = 512;
const WINDOW = 600_000;
const MAX_PENDING_MUTATIONS = 12;
const empty = () => ({ version: 1, entries: [], blocked: [] });
const bad = (message, status, code) => Object.assign(new Error(message), { status, code });
const uid = process.getuid?.();
const validId = id => typeof id === 'string' && id.length === 36 && TADDY_UUID.test(id);

function checked(value) {
  if (value === null) return empty();
  if (value?.version !== 1 || !Array.isArray(value.entries) || value.entries.length > MAX_FEEDS ||
      !Array.isArray(value.blocked) || value.blocked.length + value.entries.length > MAX_TOMBSTONES) throw new Error('Invalid public source registry.');
  const unique = new Set();
  for (const id of value.blocked) {
    if (!validId(id) || unique.has(id)) throw new Error('Invalid public source registry.');
    unique.add(id);
  }
  for (const entry of value.entries) {
    if (!validId(entry?.id) || unique.has(entry.id) || !ACCOUNT.test(entry.addedBy || '')) throw new Error('Invalid public source registry.');
    unique.add(entry.id);
  }
  return value;
}

const publicEntry = (entry, feed, error) => ({
  id: entry.id, source: TADDY_SOURCE, seriesId: `${TADDY_SOURCE}-${entry.id}`,
  sourceUrl: taddyFeedUrl(entry.id), policyUrl: TADDY_POLICY_URL,
  available: Boolean(feed), ...(error ? { code: error.code } : {}),
  ...(feed ? { title: feed.title, description: feed.description, coverUrl: feed.coverUrl, attribution: feed.attribution, creators: feed.creators,
    licenseUrl: TADDY_RIGHTS_URL, chapters: feed.issues.length } : {}),
});

export function createMangaSourceRegistry({ dataDirectory, now = Date.now, feeds = createTaddyFeeds({ now }) } = {}) {
  const directory = join(dataDirectory, 'manga');
  const filename = join(directory, 'public-feeds.json');
  const store = new UserStore(filename, { lockTimeoutMs: 1000 });
  const attempts = new Map();
  let globalAttempt = { since: 0, count: 0 }, mutations = 0;
  async function inspectStore() {
    try {
      const parent = await lstat(directory);
      if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o022) || (uid !== undefined && parent.uid !== uid))
        throw new Error('Invalid manga source directory.');
      const file = await lstat(filename);
      if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || (file.mode & 0o077) ||
          file.size > MAX_FILE || (uid !== undefined && file.uid !== uid))
        throw new Error('Invalid public source registry file.');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  async function read() { await inspectStore(); return checked(await store.get(KEY)); }
  async function update(work) {
    await inspectStore();
    return store.update(KEY, value => work(checked(value)));
  }
  function attempt(account) {
    const time = now();
    for (const [key, value] of attempts) if (time - value.since >= WINDOW) attempts.delete(key);
    if (time - globalAttempt.since >= WINDOW) globalAttempt = { since: time, count: 0 };
    const value = attempts.get(account) || { since: time, count: 0 };
    if ((!attempts.has(account) && attempts.size >= MAX_RATE_KEYS) || value.count >= MAX_ATTEMPTS || globalAttempt.count >= 40)
      throw bad('Too many source additions. Try again in a few minutes.', 429, 'source_rate_limited');
    value.count++;
    globalAttempt.count++;
    attempts.set(account, value);
  }
  function checkCapacity(value, id, account) {
    if (value.blocked.includes(id)) throw bad('This source was removed by the site owner.', 410, 'source_removed');
    const existing = value.entries.find(entry => entry.id === id);
    if (existing) return existing;
    if (value.entries.length >= MAX_FEEDS || value.entries.length + value.blocked.length >= MAX_TOMBSTONES)
      throw bad('The shared source list is full. Ask the site owner for help.', 409, 'source_limit');
    if (value.entries.filter(entry => entry.addedBy === account).length >= MAX_PER_ACCOUNT)
      throw bad('Your account has reached its shared source limit.', 409, 'source_account_limit');
    return null;
  }
  async function resolve(id) {
    if (!validId(id) || !(await read()).entries.some(entry => entry.id === id))
      throw new MangaPublicFeedError('source_missing');
    const feed = await feeds.get(id);
    // A removal during a provider refresh must win before returning readable metadata.
    if (!(await read()).entries.some(entry => entry.id === id)) throw new MangaPublicFeedError('source_missing');
    return feed;
  }
  return {
    resolve,
    async list() {
      const { entries } = await read();
      const results = [];
      for (let i = 0; i < entries.length; i += 4) {
        results.push(...await Promise.all(entries.slice(i, i + 4).map(async entry => {
          try { return publicEntry(entry, await feeds.get(entry.id)); }
          catch (error) {
            if (!(error instanceof MangaPublicFeedError)) throw error;
            return publicEntry(entry, null, error);
          }
        })));
      }
      const stillRegistered = new Set((await read()).entries.map(entry => entry.id));
      return results.filter(entry => stillRegistered.has(entry.id));
    },
    async add(account, url) {
      if (typeof account !== 'string' || !ACCOUNT.test(account)) throw bad('Sign in to add a source.', 401, 'source_auth_required');
      attempt(account);
      const contributor = createHash('sha256').update(`manga-public-source-owner:v1:${account}`).digest('hex');
      const id = taddyFeedId(url);
      if (mutations >= MAX_PENDING_MUTATIONS) throw bad('The source registry is busy. Try again shortly.', 503, 'source_busy');
      mutations++;
      try {
        const existing = checkCapacity(await read(), id, contributor);
        if (existing) return { entry: publicEntry(existing, await resolve(id)), duplicate: true };
        const feed = await feeds.get(id);
        let result;
        await update(value => {
          const already = checkCapacity(value, id, contributor);
          const entry = already || { id, addedBy: contributor };
          if (!already) value.entries.unshift(entry);
          result = { entry: publicEntry(entry, feed), duplicate: Boolean(already) };
          return value;
        });
        return result;
      } finally { mutations--; }
    },
    async remove(id) {
      if (!validId(id)) throw bad('Choose a valid public source.', 400, 'invalid_source');
      if (mutations >= MAX_PENDING_MUTATIONS) throw bad('The source registry is busy. Try again shortly.', 503, 'source_busy');
      mutations++;
      try {
        await update(value => {
          if (!value.entries.some(entry => entry.id === id)) throw bad('This source is no longer registered.', 404, 'source_missing');
          value.entries = value.entries.filter(entry => entry.id !== id);
          // Keep a small deny list so a user cannot undo a creator takedown by adding the same feed again.
          value.blocked.push(id);
          return value;
        });
        feeds.evict(id);
        return { removed: true };
      } finally { mutations--; }
    },
  };
}
