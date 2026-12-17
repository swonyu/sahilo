// Aggregate existing sanitized library snapshots; never return private library metadata.
export const COMMUNITY_WINDOW_DAYS = 30;
export const COMMUNITY_MIN_ACCOUNTS = 3;
export const COMMUNITY_MAX_TITLES = 12;
const WINDOW_MS = COMMUNITY_WINDOW_DAYS * 86400000;
const MAX_ACCOUNTS = 500;
const MAX_ACCOUNT_ITEMS = 10000; // Matches the existing account-library storage ceiling.
const MAX_SCANNED_ITEMS = 100000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;

// Only the caller's current active, opted-in account IDs are eligible. Retained
// libraries for deleted/recreated accounts must never be inferred as participants.
// ponytail: scan at most 100k saved items; use an incremental aggregate if this ceiling is reached.
export function aggregateCommunityPopularity(libraries, eligibleAccountIds, now = Date.now()) {
  if (!object(libraries) || !Array.isArray(eligibleAccountIds) || !Number.isFinite(now) || now < 0)
    throw new TypeError('Invalid community activity snapshot.');
  if (eligibleAccountIds.length > MAX_ACCOUNTS)
    throw new RangeError('Community activity limit exceeded.');
  const accounts = new Set();
  for (const id of eligibleAccountIds) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
      throw new TypeError('Invalid community account identity.');
    accounts.add(id);
  }
  const counts = new Map();
  let scanned = 0;
  for (const accountId of accounts) {
    if (!Object.hasOwn(libraries, accountId)) continue;
    const items = libraries[accountId]?.items;
    if (!object(items)) continue;
    const latest = new Map();
    let accountItems = 0;
    for (const key in items) {
      if (!Object.hasOwn(items, key)) continue;
      if (++accountItems > MAX_ACCOUNT_ITEMS || ++scanned > MAX_SCANNED_ITEMS)
        throw new RangeError('Community activity limit exceeded.');
      const item = items[key];
      if (!object(item) || !['movie', 'series'].includes(item.type) || typeof item._id !== 'string') continue;
      const id = item._id.match(item.type === 'series'
        ? /^(tt\d{1,12})(?::\d{1,6}:\d{1,6})?$/ : /^(tt\d{1,12})$/)?.[1];
      const mtime = time(item._mtime);
      if (!id || !Number.isFinite(mtime) || mtime <= 0 || mtime > now) continue;
      const title = `${item.type}:${id}`, previous = latest.get(title);
      // Equal-time removal wins regardless of record order; an older entry cannot resurrect it.
      if (previous && (previous.mtime > mtime || (previous.mtime === mtime && previous.item.removed === true))) continue;
      latest.set(title, { id, item, mtime });
    }
    for (const [title, { id, item }] of latest) {
      if (item.removed === true || !object(item.state)) continue;
      const { timeWatched = 0, duration = 0, flaggedWatched = 0, lastWatched } = item.state;
      const watchedAt = time(lastWatched);
      if (!Number.isFinite(watchedAt) || watchedAt <= 0 || watchedAt < now - WINDOW_MS || watchedAt > now ||
          ![timeWatched, duration, flaggedWatched].every(validNumber)) continue;
      // Same meaningful-viewing rule as Home: explicit watched, or >=2 minutes
      // and >=8% when duration is known. A save, seek or timestamp alone is not a vote.
      if (!flaggedWatched && (timeWatched < 120000 || (duration > 0 && timeWatched / duration < 0.08))) continue;
      const counted = counts.get(title);
      counts.set(title, { id, type: item.type, count: (counted?.count || 0) + 1 });
    }
  }
  return [...counts.values()].filter(item => item.count >= COMMUNITY_MIN_ACCOUNTS)
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type) || a.id.localeCompare(b.id))
    .slice(0, COMMUNITY_MAX_TITLES).map(({ id, type }) => ({ id, type }));
}
