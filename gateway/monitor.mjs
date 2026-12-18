// Owner-only, bounded playback diagnostics. No media URLs or credentials are retained.
import { randomBytes } from 'node:crypto';
import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';

const states = new Set([
  'loading',
  'playing',
  'paused',
  'buffering',
  'ended',
  'error',
  'awaiting-confirmation',
  'external',
  'closed',
]);
const numericFields = {
  timeSeconds: 1e7,
  durationSeconds: 1e7,
  bufferSeconds: 1e7,
  width: 16384,
  height: 16384,
  totalFrames: 1e10,
  droppedFrames: 1e10,
  playbackRate: 16,
  volume: 100,
  readyState: 4,
  networkState: 3,
  audioTrackCount: 100,
  deviceCores: 1024,
  deviceMemoryGB: 1024,
  screenWidth: 32768,
  screenHeight: 32768,
  networkDownlinkMbps: 1e5,
  networkRttMs: 1e6,
  gatewayRttMs: 1e6,
};
const enums = {
  mediaType: ['movie', 'series', 'other'],
  provider: ['TorBox', 'HTTPS source', 'Other provider'],
  sourceQuality: ['4K', '1080p', '720p', 'Other', 'Unknown'],
  videoCodecLabel: ['HEVC', 'AVC', 'AV1', 'VP9'],
  audioCodecLabel: ['E-AC3', 'AC3', 'AAC', 'DTS', 'TrueHD', 'Opus', 'FLAC'],
  audioChannelsLabel: ['2.0', '5.1', '7.1', 'Atmos'],
  hdrLabel: ['Dolby Vision', 'HDR10+', 'HDR', 'SDR / unspecified'],
  browser: ['Chrome', 'Edge', 'Firefox', 'Safari', 'Other'],
  platform: ['Windows', 'macOS', 'Linux', 'Android', 'iOS', 'Other'],
  effectiveType: ['slow-2g', '2g', '3g', '4g'],
  connectionType: [
    'bluetooth',
    'cellular',
    'ethernet',
    'none',
    'wifi',
    'wimax',
    'other',
    'unknown',
  ],
  visibility: ['visible', 'hidden'],
};
const safeText = (value, length) =>
  typeof value === 'string'
    ? value
        .replace(/(?:https?:\/\/|stremio:\/\/|file:\/\/|magnet:)[^\s]+/gi, '[redacted]')
        .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[redacted]')
        .replace(/[A-Za-z0-9_-]{40,}/g, '[redacted]')
        .replace(/[^\x20-\x7e\x80-\uffff]/g, ' ')
        .slice(0, length)
    : null;

export function sanitizePlayback(body) {
  if (
    !body ||
    Array.isArray(body) ||
    typeof body !== 'object' ||
    typeof body.tabId !== 'string' ||
    !/^[a-f0-9]{24,64}$/.test(body.tabId) ||
    !states.has(body.state)
  )
    return null;
  const result = { tabId: body.tabId, state: body.state };
  for (const [key, cap] of Object.entries(numericFields)) {
    const value = body[key];
    result[key] =
      typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.round(Math.min(value, cap) * 100) / 100
        : null;
  }
  for (const [key, values] of Object.entries(enums))
    result[key] = values.includes(body[key]) ? body[key] : null;
  for (const [key, limit] of Object.entries({
    title: 160,
    episode: 100,
    audioLanguage: 40,
    audioTrack: 100,
    engine: 60,
    errorCode: 60,
  }))
    result[key] = safeText(body[key], limit);
  for (const key of ['muted', 'online', 'saveData'])
    result[key] = typeof body[key] === 'boolean' ? body[key] : null;
  result.sourceHost =
    typeof body.sourceHost === 'string' &&
    body.sourceHost.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(body.sourceHost)
      ? safeText(body.sourceHost.toLowerCase(), 253)
      : null;
  return result;
}

async function optionalFile(path) {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch {
    return null;
  }
}
export function createHostReader({ dataDirectory = '/data' } = {}) {
  let cached, pending, previous;
  return async () => {
    if (cached && Date.now() - cached.sampledAt < 5000) return cached;
    if (pending) return pending;
    pending = (async () => {
      const sampledAt = Date.now();
      const cpus = os.cpus();
      const cpu = cpus.reduce(
        (sum, item) => ({
          idle: sum.idle + item.times.idle,
          total: sum.total + Object.values(item.times).reduce((a, b) => a + b, 0),
        }),
        { idle: 0, total: 0 },
      );
      const [memoryCurrent, memoryMax, cpuMax, netText, disk] = await Promise.all([
        optionalFile('/sys/fs/cgroup/memory.current'),
        optionalFile('/sys/fs/cgroup/memory.max'),
        optionalFile('/sys/fs/cgroup/cpu.max'),
        optionalFile('/proc/net/dev'),
        statfs(dataDirectory).catch(() => null),
      ]);
      const network =
        netText === null
          ? null
          : netText
              .split('\n')
              .slice(2)
              .reduce(
                (sum, line) => {
                  const [name, counters] = line.split(':');
                  if (!counters || name.trim() === 'lo') return sum;
                  const values = counters.trim().split(/\s+/).map(Number);
                  return { received: sum.received + values[0], sent: sum.sent + values[8] };
                },
                { received: 0, sent: 0 },
              );
      const seconds = previous ? (sampledAt - previous.sampledAt) / 1000 : 0;
      const cpuDelta = previous ? cpu.total - previous.cpu.total : 0;
      const [quota, period] = (cpuMax || '').split(' ').map(Number);
      cached = {
        sampledAt,
        scope: 'Gateway container / host OS environment (WSL on this deployment)',
        platform: os.platform(),
        release: os.release(),
        architecture: os.arch(),
        node: process.version,
        cpuModel: cpus[0]?.model || null,
        logicalCores: cpus.length,
        cpuBusyPercent:
          cpuDelta > 0
            ? Math.round((1 - (cpu.idle - previous.cpu.idle) / cpuDelta) * 1000) / 10
            : null,
        memoryTotalBytes: os.totalmem(),
        memoryFreeBytes: os.freemem(),
        processMemoryBytes: process.memoryUsage().rss,
        containerMemoryBytes: memoryCurrent === null ? null : Number(memoryCurrent),
        containerMemoryLimitBytes: memoryMax && memoryMax !== 'max' ? Number(memoryMax) : null,
        containerCpuLimit: Number.isFinite(quota) && period > 0 ? quota / period : null,
        uptimeSeconds: Math.round(process.uptime()),
        hostUptimeSeconds: Math.round(os.uptime()),
        diskTotalBytes: disk ? disk.blocks * disk.bsize : null,
        diskFreeBytes: disk ? disk.bavail * disk.bsize : null,
        receivedBytesPerSecond:
          network && previous?.network && seconds > 0
            ? Math.max(0, (network.received - previous.network.received) / seconds)
            : null,
        sentBytesPerSecond:
          network && previous?.network && seconds > 0
            ? Math.max(0, (network.sent - previous.network.sent) / seconds)
            : null,
      };
      previous = { cpu, network, sampledAt };
      return cached;
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
}

export function createPlaybackMonitor({
  sessions,
  readUsers,
  owners,
  readHost,
  usage,
  now = Date.now,
}) {
  const entries = new Map();
  const rates = new Map();
  const requests = { total: 0, clientErrors: 0, serverErrors: 0, inFlight: 0 };
  const staleMs = 45_000,
    retentionMs = 15 * 60_000;
  const prune = () => {
    for (const [key, row] of entries)
      if (
        !sessions.has(row.sessionKey) ||
        sessions.get(row.sessionKey).expires <= now() ||
        now() - row.updatedAt > retentionMs
      )
        entries.delete(key);
    for (const [key, value] of rates)
      if (!sessions.has(key) || value.until <= now()) rates.delete(key);
  };
  return {
    requestMiddleware(_req, res, next) {
      requests.total++;
      requests.inFlight++;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        requests.inFlight--;
        if (res.statusCode >= 500) requests.serverErrors++;
        else if (res.statusCode >= 400) requests.clientErrors++;
      };
      res.once('finish', finish);
      res.once('close', finish);
      next();
    },
    record(auth, body, clientIp) {
      const data = sanitizePlayback(body);
      if (!data) return 400;
      prune();
      const rate = rates.get(auth.key) || { count: 0, until: now() + 60_000 };
      rates.set(auth.key, rate);
      if (++rate.count > 60) return 429;
      const key = `${auth.key}:${data.tabId}`;
      if (data.state === 'closed') {
        entries.delete(key);
        return 204;
      }
      const old = entries.get(key);
      if (old && now() - old.updatedAt < 2000) return 429;
      if (
        !old &&
        (entries.size >= 256 ||
          [...entries.values()].filter((row) => row.sessionKey === auth.key).length >= 8)
      )
        return 429;
      const events = old?.events || [];
      const seconds =
        old &&
        old.data.state === 'playing' &&
        old.data.title === data.title &&
        now() - old.updatedAt <= 30000
          ? (now() - old.updatedAt) / 1000
          : 0;
      usage?.recordPlayback(auth.username, data, seconds);
      if (
        !old ||
        old.data.state !== data.state ||
        old.data.title !== data.title ||
        old.data.errorCode !== data.errorCode
      )
        events.push({ at: now(), state: data.state, errorCode: data.errorCode });
      entries.set(key, {
        id: old?.id || randomBytes(12).toString('hex'),
        sessionKey: auth.key,
        username: auth.username,
        clientIp,
        updatedAt: now(),
        data,
        events: events.slice(-20),
      });
      return 204;
    },
    async snapshot() {
      const users = (await readUsers()).users;
      for (const [key, session] of sessions)
        if (
          !users[session.username] ||
          users[session.username].revision !== session.revision ||
          session.expires <= now()
        )
          sessions.delete(key);
      prune();
      const viewers = [...entries.values()].map((row) => {
        const data = { ...row.data };
        delete data.tabId;
        return {
          id: row.id,
          username: row.username,
          clientIp: row.clientIp,
          updatedAt: row.updatedAt,
          stale: now() - row.updatedAt > staleMs,
          ...data,
          events: row.events,
        };
      });
      return {
        sampledAt: now(),
        staleAfterSeconds: staleMs / 1000,
        retentionMinutes: retentionMs / 60_000,
        accounts: Object.keys(users)
          .sort()
          .map((username) => ({
            username,
            owner: owners.has(username),
            signedInSessions: [...sessions.values()].filter(
              (session) => session.username === username,
            ).length,
          })),
        viewers,
        usage: usage ? await usage.snapshot() : null,
        requests: { ...requests },
        host: await readHost().catch(() => null),
      };
    },
  };
}
