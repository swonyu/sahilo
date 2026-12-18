// Local, authenticated range relay for HTTPS seeds listed in reader torrent metadata.
import express from 'express';
import { isIP } from 'node:net';
import { publicIPv4, requestPdf } from '../books.mjs';

const MiB = 1024 * 1024;
const rangeLimit = 4 * MiB;
const windowMs = 10 * 60_000;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const problem = (message, status = 502) => Object.assign(new Error(message), { status });
const unavailable = () => problem('The webseed did not return the expected file range.');

function publicUrl(value, base) {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[^\x20-\x7e\x80-\uffff]|[\s\\]/.test(value)) return null;
  let url;
  try { url = new URL(value, base); } catch { return null; }
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || host.startsWith('[') ||
      (!isIP(host) && (!host.includes('.') || /(?:^|\.)(?:local|localhost|internal|home|lan|test|invalid|onion|arpa)$/.test(host))) ||
      (isIP(host) && !publicIPv4(host))) return null;
  return url;
}

async function fetchRange(url, range, signal, transport, charge) {
  for (let hop = 0; hop <= 3; hop++) {
    signal.throwIfAborted();
    // requestPdf checks all IPv4 answers and pins its socket to a validated address.
    // Literal IP addresses bypass Node's DNS callback, so publicUrl checks those too.
    const response = await transport(url, { signal, range, accept: '*/*' });
    try {
      if (redirectStatuses.has(response.statusCode)) {
        url = publicUrl(response.headers.location, url);
        if (!url || hop === 3) throw unavailable();
        continue;
      }
      const { start, length, total, end } = range;
      const full = response.statusCode === 200;
      if (full) {
        // Some static hosts ignore Range for small sidecars sharing a torrent piece.
        if (response.headers['content-range'] !== undefined || (length !== total && total > 64 * 1024)) throw unavailable();
      } else if (response.statusCode !== 206 || response.headers['content-range'] !== `bytes ${start}-${end}/${total}`) {
        throw unavailable();
      }
      if (response.headers['content-encoding'] && response.headers['content-encoding'].toLowerCase() !== 'identity') throw unavailable();
      const expected = full ? total : length;
      const declared = response.headers['content-length'];
      if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) !== expected)) throw unavailable();
      if (full) charge(total - length);
      const result = Buffer.allocUnsafe(expected);
      let used = 0;
      for await (const bytes of response) {
        signal.throwIfAborted();
        if (used + bytes.length > expected) throw unavailable();
        bytes.copy(result, used);
        used += bytes.length;
      }
      if (used !== expected) throw unavailable();
      return full ? result.subarray(start, start + length) : result;
    } finally { response.destroy(); }
  }
}

export function mountReadingWebseed(app, { transport = requestPdf, now = Date.now } = {}) {
  const budgets = new Map();
  let active = 0, globalStart = now(), globalBytes = 0;
  const path = '/reading-webseed/range';
  const parse = express.json({ limit: '8kb', strict: true });
  app.post(path, (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    if (!req.isPrivateSite) return res.status(404).json({ message: 'Local reading downloads are unavailable.' });
    if (!req.auth?.accountId) return res.status(401).json({ message: 'Sign in to download a reading file.' });
    if (req.headers.origin !== req.siteOrigin) return res.status(403).json({ message: 'Request origin rejected.' });
    if (req.headers['x-streamio-account'] !== req.auth.accountId) return res.status(409).json({ message: 'Your account changed. Reopen downloads.' });
    parse(req, res, err => err ? res.status(err.type === 'entity.too.large' ? 413 : 400).json({ message: 'Invalid webseed range request.' }) : next());
  }, async (req, res) => {
    const { url: address, start, length, total } = req.body || {};
    const url = publicUrl(address);
    if (!url || !Number.isSafeInteger(total) || total < 1 || total > 8 * 1024 * MiB || !Number.isSafeInteger(start) || start < 0 ||
        !Number.isSafeInteger(length) || length < 1 || length > rangeLimit || start + length > total)
      return res.status(400).json({ message: 'Invalid public HTTPS webseed or file range.' });
    const time = now();
    if (time - globalStart >= windowMs) { globalStart = time; globalBytes = 0; }
    for (const [account, budget] of budgets) if (!budget.active && time - budget.start >= windowMs) budgets.delete(account);
    const owner = req.auth.accountId;
    if (!budgets.has(owner)) {
      if (budgets.size >= 256) return res.status(429).json({ message: 'Reading downloads are busy. Please retry later.' });
      budgets.set(owner, { start: time, active: 0, requests: 0, bytes: 0 });
    }
    const budget = budgets.get(owner);
    if (active >= 8 || budget.active >= 4 || budget.requests >= 1600)
      return res.status(429).json({ message: 'Reading downloads are busy. Please retry later.' });
    const charge = bytes => {
      // Allow a full 256 MiB shelf file and both of its boundary pieces.
      if (globalBytes + bytes > 1024 * MiB || budget.bytes + bytes > 384 * MiB)
        throw problem('The reading transfer allowance is used. Please retry later.', 429);
      globalBytes += bytes; budget.bytes += bytes;
    };
    active++; budget.active++; budget.requests++;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 30_000);
    res.once('close', abort);
    try {
      charge(length);
      const end = start + length - 1;
      const content = await fetchRange(url, { start, end, length, total, header: `bytes=${start}-${end}` }, controller.signal, transport, charge);
      if (!res.destroyed) res.type('application/octet-stream').set('Content-Length', String(length)).end(content);
    } catch (error) {
      const limited = error.status === 429;
      if (!res.destroyed) res.status(limited ? 429 : 502).json({ message: limited ? 'The reading transfer allowance is used. Please retry later.' : 'The webseed did not return the expected file range.' });
    } finally {
      clearTimeout(timer); res.off('close', abort); budget.active--; active--;
    }
  });
}
