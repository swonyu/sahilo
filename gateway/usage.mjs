import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

const HOUR = 3600000;
const RETENTION = 7 * 24 * HOUR;
const MAX_ROWS = 5000;
export function createUsageStore({ filename, now = Date.now }) {
  let rows = new Map(),
    startedAt = now(),
    persistenceError = false,
    invalidFile = false;
  let queue = (async () => {
    try {
      const saved = JSON.parse(await readFile(filename, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.rows) || saved.rows.length > MAX_ROWS)
        throw Error('Invalid usage file');
      rows = new Map(
        saved.rows
          .filter((row) => Number.isFinite(row.hour) && typeof row.username === 'string')
          .map((row) => [key(row), row]),
      );
      startedAt = saved.startedAt || startedAt;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        persistenceError = true;
        invalidFile = true;
      }
    }
  })();
  function key(row) {
    return createHash('sha256')
      .update(JSON.stringify([row.hour, row.username, row.title, row.episode]))
      .digest('hex');
  }
  function prune() {
    for (const [id, row] of rows) if (row.hour < now() - RETENTION) rows.delete(id);
    if (rows.size > MAX_ROWS)
      for (const row of [...rows.values()]
        .sort((a, b) => a.hour - b.hour)
        .slice(0, rows.size - MAX_ROWS))
        rows.delete(key(row));
  }
  async function persist() {
    if (invalidFile) return; // Keep an unreadable history file intact for recovery.
    await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
    const temp = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temp, JSON.stringify({ version: 1, startedAt, rows: [...rows.values()] }), {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temp, filename);
      persistenceError = false;
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }
  function record(username, report, seconds = 0) {
    queue = queue
      .then(async () => {
        const base = {
          hour: Math.floor(now() / HOUR) * HOUR,
          username,
          title: report?.title || null,
          episode: report?.episode || null,
        };
        const id = key(base);
        const row = rows.get(id) || {
          ...base,
          firstSeen: now(),
          lastSeen: now(),
          signIns: 0,
          estimatedWatchSeconds: 0,
          playbackReports: 0,
          bufferingReports: 0,
          errorReports: 0,
        };
        row.lastSeen = now();
        if (!report) row.signIns++;
        else {
          row.playbackReports++;
          row.estimatedWatchSeconds += Math.min(30, Math.max(0, seconds));
          if (report.state === 'buffering') row.bufferingReports++;
          if (report.state === 'error') row.errorReports++;
        }
        rows.set(id, row);
        prune();
        await persist();
      })
      .catch(() => {
        persistenceError = true;
      });
    return queue;
  }
  return {
    recordSignIn: (username) => record(username, null),
    recordPlayback: (username, report, seconds) => record(username, report, seconds),
    flush: () => queue,
    async snapshot() {
      await queue;
      prune();
      const since = Math.floor((now() - 24 * HOUR) / HOUR) * HOUR;
      const accounts = new Map();
      for (const row of rows.values()) {
        if (row.hour < since) continue;
        const account = accounts.get(row.username) || {
          username: row.username,
          signIns: 0,
          estimatedWatchSeconds: 0,
          playbackReports: 0,
          bufferingReports: 0,
          errorReports: 0,
          titles: [],
        };
        for (const name of [
          'signIns',
          'estimatedWatchSeconds',
          'playbackReports',
          'bufferingReports',
          'errorReports',
        ])
          account[name] += row[name] || 0;
        if (
          row.title &&
          !account.titles.some((item) => item.title === row.title && item.episode === row.episode)
        )
          account.titles.push({ title: row.title, episode: row.episode });
        accounts.set(row.username, account);
      }
      return {
        startedAt,
        from: since,
        to: now(),
        retentionDays: 7,
        persistenceError,
        measurement:
          'Hourly aggregates. Watching time is estimated from heartbeats, capped at 30 seconds per interval. Missing history is unknown, not zero.',
        accounts: [...accounts.values()].sort((a, b) => a.username.localeCompare(b.username)),
      };
    },
  };
}
