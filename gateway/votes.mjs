// Optional song poll. Missing or invalid nominations leave the feature disabled.
import express from 'express';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { UserStore } from './store.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ACCOUNT_ID = /^[a-f0-9]{64}$/;
const validId = value => typeof value === 'string' && ID.test(value);
const DEFAULT_PREVIEW_HOSTS = [
  /^audio-ssl\.itunes\.apple\.com$/, /^[a-z0-9-]+\.itunes\.apple\.com$/,
  /^[a-z0-9-]+\.mzstatic\.com$/, /^cdnt-preview\.dzcdn\.net$/,
  /^cdns-preview-[a-z0-9]\.dzcdn\.net$/, /^p\.scdn\.co$/,
];
const OPEN_HOSTS = new Set(['music.apple.com', 'open.spotify.com', 'deezer.com', 'www.deezer.com',
  'music.youtube.com', 'www.youtube.com', 'youtube.com', 'youtu.be', 'soundcloud.com', 'www.soundcloud.com']);
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[^\x20-\x7e\x80-\uffff]/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code, status = 503) => Object.assign(new Error(code), { code, status });

export function httpsUrl(value, hostAllowed = () => true) {
  if (typeof value !== 'string' || value.length > 2048 || /[^\x21-\x7e\x80-\uffff]/.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(host) || host === 'localhost' || host.endsWith('.localhost')) return null;
    return hostAllowed(url.hostname) ? url.href : null;
  } catch { return null; }
}

export function validatePoll(raw, { previewHosts = DEFAULT_PREVIEW_HOSTS, extraHosts = [], now = Date.now(), includeClosed = false } = {}) {
  const previewAllowed = host => extraHosts.includes(host) || previewHosts.some(pattern => pattern.test(host));
  const openAllowed = host => OPEN_HOSTS.has(host) || /^[a-z0-9-]+\.bandcamp\.com$/.test(host);
  if (!record(raw) || !validId(raw.id) || !text(raw.title, 120)) return null;
  if (raw.closesAt !== undefined) {
    if (typeof raw.closesAt !== 'string') return null;
    const closes = Date.parse(raw.closesAt);
    if (!Number.isFinite(closes) || (!includeClosed && closes <= now)) return null;
  }
  if (!Array.isArray(raw.nominees) || raw.nominees.length !== 3) return null;
  const seen = new Set();
  const nominees = [];
  for (const item of raw.nominees) {
    if (!record(item) || !validId(item.id) || seen.has(item.id) || !text(item.title, 120) || !text(item.artist, 120)) return null;
    const previewUrl = httpsUrl(item.previewUrl, previewAllowed);
    const openUrl = httpsUrl(item.openUrl, openAllowed);
    const previewStart = item.previewStart === undefined ? 0 : item.previewStart;
    if (!previewUrl || !openUrl || !Number.isFinite(previewStart) || previewStart < 0 || previewStart > 600) return null;
    seen.add(item.id);
    nominees.push({ id: item.id, title: item.title.trim(), artist: item.artist.trim(), previewUrl, openUrl, previewStart });
  }
  return { id: raw.id, title: raw.title.trim(), nominees, ...(raw.closesAt ? { closesAt: raw.closesAt } : {}) };
}

// Deadline extensions do not change a ballot. Replacing nominees requires a new poll id.
const fingerprint = poll => createHash('sha256').update(JSON.stringify({ id: poll.id, nominees: poll.nominees })).digest('hex');
async function checkSize(filename, max) {
  try { if ((await stat(filename)).size > max) throw fail('unavailable'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function readPoll(filename) {
  try { await checkSize(filename, 32768); return JSON.parse(await readFile(filename, 'utf8')); }
  catch { return null; }
}
function ballotsFor(value, poll) {
  if (value === null) return {};
  if (!record(value) || !record(value.ballots) || typeof value.fingerprint !== 'string') throw fail('unavailable');
  if (value.fingerprint !== fingerprint(poll)) throw fail('poll_changed', 409);
  for (const [accountId, ballot] of Object.entries(value.ballots)) {
    if (!ACCOUNT_ID.test(accountId) || !record(ballot) || !poll.nominees.some(item => item.id === ballot.nominee) || typeof ballot.at !== 'string') throw fail('unavailable');
  }
  return value.ballots;
}

export function mountVotes(app, { requireAuth, originCheck, owners, pollFile, votesFile, extraPreviewHosts = [], now = () => Date.now() }) {
  // Reuse the gateway's atomic, cross-process lock and 0600 file persistence.
  // Each record is a poll; ballots are indexed by the stable account identity, never a username.
  const store = new UserStore(votesFile, { validKey: validId });
  const currentPoll = async (includeClosed = false) => validatePoll(await readPoll(pollFile), { extraHosts: extraPreviewHosts, now: now(), includeClosed });
  const readBallots = async poll => {
    await checkSize(votesFile, 4 * 1024 * 1024);
    return ballotsFor(await store.get(poll.id), poll);
  };
  const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
  const accountId = req => typeof req.auth?.accountId === 'string' && ACCOUNT_ID.test(req.auth.accountId) ? req.auth.accountId : null;
  const run = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (error) { res.status(error.status || 503).json({ code: error.status ? error.code : 'unavailable' }); }
  };

  app.get('/votes/current.json', noStore, requireAuth, run(async (req, res) => {
    const poll = await currentPoll();
    if (!poll) return res.json({ poll: null, vote: null });
    const identity = accountId(req);
    if (!identity) return res.status(401).json({ code: 'sign_in_required' });
    const ballots = await readBallots(poll);
    return res.json({ poll, vote: ballots[identity]?.nominee ?? null });
  }));

  app.post('/votes/current', noStore, requireAuth, originCheck, express.json({ limit: '1kb', strict: true }), run(async (req, res) => {
    const { pollId, nomineeId } = req.body || {};
    if (!validId(pollId) || !validId(nomineeId)) return res.status(400).json({ code: 'invalid_request' });
    const identity = accountId(req);
    if (!identity) return res.status(401).json({ code: 'sign_in_required' });
    const poll = await currentPoll();
    if (!poll || poll.id !== pollId) return res.status(409).json({ code: 'poll_closed' });
    if (!poll.nominees.some(item => item.id === nomineeId)) return res.status(400).json({ code: 'invalid_nominee' });
    await checkSize(votesFile, 4 * 1024 * 1024);
    let result;
    await store.update(poll.id, async previous => {
      const fresh = await currentPoll();
      if (!fresh || fresh.id !== poll.id) throw fail('poll_closed', 409);
      if (fingerprint(fresh) !== fingerprint(poll)) throw fail('poll_changed', 409);
      const ballots = ballotsFor(previous, fresh);
      const existing = ballots[identity]?.nominee;
      if (existing) {
        result = { vote: existing, conflict: existing !== nomineeId };
        return previous;
      }
      result = { vote: nomineeId, conflict: false };
      return { fingerprint: fingerprint(fresh), ballots: { ...ballots, [identity]: { nominee: nomineeId, at: new Date(now()).toISOString() } } };
    });
    return result.conflict ? res.status(409).json({ code: 'already_voted', vote: result.vote }) : res.json({ vote: result.vote });
  }));

  // Owners can read aggregate totals after a deadline, but never individual ballots.
  app.get('/votes/results.json', noStore, requireAuth, run(async (req, res) => {
    if (!owners.has(req.auth.username)) return res.status(403).json({ code: 'owner_required' });
    const poll = await currentPoll(true);
    if (!poll) return res.json({ poll: null });
    const ballots = await readBallots(poll);
    const counts = Object.fromEntries(poll.nominees.map(item => [item.id, 0]));
    for (const ballot of Object.values(ballots)) if (Object.hasOwn(counts, ballot.nominee)) counts[ballot.nominee] += 1;
    return res.json({ poll: { id: poll.id, title: poll.title }, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) });
  }));
}
