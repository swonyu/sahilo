import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile, rm, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserStore } from './store.mjs';

export const LIMITS = Object.freeze({ images: 2, imageBytes: 2 * 1024 * 1024, voiceBytes: 4 * 1024 * 1024,
  totalBytes: 8 * 1024 * 1024, text: 4000, retentionDays: 30, diskBytes: 250 * 1024 * 1024, reports: 1000 });
const DAY = 86400000;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const identity = req => createHash('sha256').update(String(req.auth.accountId || req.auth.revision)).digest('hex');
// Context is an opaque form binding, not a credential or user-supplied identity.
const formContext = req => createHash('sha256').update(JSON.stringify([
  'feedback-form-v1', identity(req), String(req.auth.revision || ''), String(req.auth.key || ''),
])).digest('hex');
const reportId = s => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
const visible = (r, req, owners) => owners.has(req.auth.username) || (r.by === req.auth.username && r.identity === identity(req));

function checkDimensions(w, h) {
  if (!w || !h || w > 12000 || h > 12000 || w * h > 40000000) throw fail('Image dimensions are too large.');
}
function jpegDimensions(bytes) {
  let i = 2;
  while (i + 4 < bytes.length) {
    if (bytes[i++] !== 255) throw fail('Invalid JPEG picture.');
    while (bytes[i] === 255) i++;
    const marker = bytes[i++];
    if (marker === 217 || marker === 218) break;
    if (marker === 1 || marker >= 208 && marker <= 215) continue;
    const length = bytes.readUInt16BE(i);
    if (length < 2 || i + length > bytes.length) break;
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 8) {
      checkDimensions(bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)); return;
    }
    i += length;
  }
  throw fail('Invalid JPEG picture.');
}
// File names and client MIME headers never choose a path or executable type.
export function sniff(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    checkDimensions(w, h);
    return { mime: 'image/png', ext: 'png', kind: 'image' };
  }
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) { jpegDimensions(bytes); return { mime: 'image/jpeg', ext: 'jpg', kind: 'image' }; }
  if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const format = bytes.toString('ascii', 12, 16);
    if (format === 'VP8X') checkDimensions(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
    else if (format === 'VP8L' && bytes[20] === 47) { const bits = bytes.readUInt32LE(21); checkDimensions((bits & 16383) + 1, ((bits >>> 14) & 16383) + 1); }
    else if (format === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42]))) checkDimensions(bytes.readUInt16LE(26) & 16383, bytes.readUInt16LE(28) & 16383);
    else throw fail('Invalid WebP picture.');
    return { mime: 'image/webp', ext: 'webp', kind: 'image' };
  }
  if (bytes.length >= 32 && bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')) && bytes.subarray(0, 4096).includes(Buffer.from('webm')))
    return { mime: 'audio/webm', ext: 'webm', kind: 'voice' };
  if (bytes.length >= 32 && bytes.toString('ascii', 0, 4) === 'OggS' && bytes.subarray(0, 256).includes(Buffer.from('OpusHead')))
    return { mime: 'audio/ogg', ext: 'ogg', kind: 'voice' };
  if (bytes.length >= 24 && bytes.toString('ascii', 4, 8) === 'ftyp' && /^(M4A |isom|mp42|mp41)/.test(bytes.toString('ascii', 8, 12)))
    return { mime: 'audio/mp4', ext: 'm4a', kind: 'voice' };
  throw fail('Use PNG, JPEG or WebP pictures, or a voice note recorded here.');
}
// Scan the bounded encoded input in constant stack space. Repeated-group regexes
// overflow V8's regexp stack on legitimate maximum-size voice notes.
function validBase64(data) {
  if (data.length % 4 !== 0) return false;
  const end = data.length - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
  for (let i = 0; i < end; i++) {
    const c = data.charCodeAt(i);
    if (!(c >= 65 && c <= 90 || c >= 97 && c <= 122 || c >= 48 && c <= 57 || c === 43 || c === 47)) return false;
  }
  return true;
}
export function validateSubmission(body) {
  if (!body || body.consent !== true) throw fail('Please accept the feedback privacy notice.');
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length > LIMITS.text) throw fail('Keep your message under 4,000 characters.');
  if (!Array.isArray(body.files) || body.files.length > 3) throw fail('Attach up to two pictures and one voice note.');
  const files = []; let images = 0, voices = 0, total = 0;
  for (const item of body.files) {
    if (!item || !['image', 'voice'].includes(item.kind) || typeof item.data !== 'string' || item.data.length > 4 * Math.ceil(LIMITS.voiceBytes / 3) || !validBase64(item.data)) throw fail('Invalid attachment.');
    const bytes = Buffer.from(item.data, 'base64');
    if (!bytes.length) throw fail('The attachment is empty.');
    const type = sniff(bytes);
    if (type.kind !== item.kind || bytes.length > (type.kind === 'image' ? LIMITS.imageBytes : LIMITS.voiceBytes)) throw fail('Pictures may be up to 2 MB each; voice notes up to 4 MB.');
    if (type.kind === 'image') images++; else voices++;
    total += bytes.length;
    files.push({ ...type, bytes });
  }
  if (images > LIMITS.images || voices > 1 || total > LIMITS.totalBytes) throw fail('Attach up to two pictures and one voice note, 8 MB total.');
  if (!text && !files.length) throw fail('Write a message or add an attachment.');
  return { text, files, total };
}
export function analyzeText(text, files = []) {
  // Deliberately local rules, not a claim of AI diagnosis. Reports never execute commands.
  const groups = [ ['Audio', /no sound|audio|sound|صوت/i], ['Subtitles', /subtitle|caption|ترجم/i],
    ['Playback', /play|buffer|loading|stream|تشغيل|تحميل/i], ['Account', /login|password|account|حساب|دخول/i] ];
  const category = groups.find(([, pattern]) => pattern.test(text))?.[0] || 'General';
  return { category, method: 'local-rules', summary: category === 'Audio' ? 'Check the selected source, audio track and browser support. Reproduce before changing playback code.' : 'Read the report and reproduce the issue before making changes.',
    attachmentReview: files.length ? 'Owner review needed. Images and audio have not been automatically interpreted or transcribed.' : null,
    analyzedAt: new Date().toISOString() };
}
const privacy = 'Your message, chosen pictures or recording, username and submission time are shared privately with this Sahilo server’s owner for troubleshooting. No browsing history, playback URLs, passwords or session transcript are collected automatically. Do not include passwords, private keys or other people’s private information. Reports and attachments are removed from the active inbox after 30 days. Local text categorization runs automatically; pictures and voice notes need review. Fixes are investigated and tested, not guaranteed immediately.';
const shell = (title, content, { embed = false, script = false } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Sahilo</title><link rel="stylesheet" href="/feedback/assets/feedback.css">${script ? '<script src="/feedback/assets/feedback.js" defer></script>' : ''}</head><body class="${embed ? 'embedded' : ''}"><main><header><div><span class="eyebrow">SAHILO</span><h1>${escape(title)}</h1></div><a href="/" class="close" data-close aria-label="Close feedback">×</a></header>${content}</main></body></html>`;
const formPage = (owner, embed, context) => shell('Send feedback', `<p class="intro">Report an issue, suggest an idea, or tell us what is working well.</p><form id="feedback-form" data-context="${context}"><label class="sr" for="feedback-text">Your feedback</label><textarea id="feedback-text" maxlength="4000" rows="6" placeholder="What happened? What were you trying to do?"></textarea><div class="tools"><label class="button secondary" for="pictures">＋ Add pictures</label><input id="pictures" class="sr" type="file" accept="image/png,image/jpeg,image/webp" multiple><button type="button" class="secondary" id="record">● Record voice note</button></div><p class="hint">Up to 2 pictures (2 MB each) and 1 voice note (4 MB). Recording stops at 60 seconds.</p><div id="attachments"></div><p id="recording-status" role="status" aria-live="polite"></p><details><summary>Privacy and what happens next</summary><p class="hint">${privacy}</p></details><label class="consent"><input id="consent" type="checkbox" required> I agree to send the information I choose to the server owner for review.</label><p id="result" role="status" aria-live="polite"></p><div class="actions"><a href="/" class="button secondary" data-close>Cancel</a><button id="send" type="submit">Send feedback</button></div></form><nav class="footer"><a href="/feedback/mine">My reports</a>${owner ? '<a href="/atlas/feedback">Review feedback</a>' : ''}</nav><noscript><p>JavaScript is needed to attach pictures and record a voice note.</p></noscript>`, { embed, script: true });
const statuses = ['open', 'investigating', 'resolved'];

export function mountFeedback(app, { requireAuth, originCheck, owners, dataDirectory, now = Date.now }) {
  const directory = join(dataDirectory, 'feedback');
  const uploads = join(directory, 'uploads');
  const index = new UserStore(join(directory, 'index.json'));
  const assetDir = fileURLToPath(new URL('./feedback-assets/', import.meta.url));
  const attempts = new Map(); let parsing = 0, worker = false, pendingDrain = false, closed = false;
  const current = () => index.get('inbox').then(v => v || { reports: {} });
  const live = r => r.expiresAt > now();
  const wrap = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  const ownerOnly = (req, res, next) => owners.has(req.auth.username) ? next() : res.status(403).send('Owner access required.');
  const harden = (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'SAMEORIGIN', 'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'" }); next();
  };
  app.use(['/feedback', '/atlas/feedback'], requireAuth, harden);
  app.get('/feedback/assets/:asset', (req, res) => {
    if (!['feedback.js', 'feedback.css', 'feedback-icon.svg'].includes(req.params.asset)) return res.status(404).end();
    return res.sendFile(req.params.asset, { root: assetDir });
  });
  app.get('/feedback', (req, res) => res.type('html').send(formPage(owners.has(req.auth.username), req.query.embed === '1', formContext(req))));

  async function sweep() {
    await mkdir(uploads, { recursive: true, mode: 0o700 });
    await index.update('inbox', async previous => {
      const state = previous || { reports: {} };
      for (const [id, r] of Object.entries(state.reports)) if (!live(r)) {
        await rm(join(uploads, id), { recursive: true, force: true }); delete state.reports[id];
      }
      // Orphans can follow a crash between media writes and committing the index.
      for (const id of await readdir(uploads)) if (reportId(id) && !state.reports[id] && (await stat(join(uploads, id))).mtimeMs < now() - DAY)
        await rm(join(uploads, id), { recursive: true, force: true });
      return state;
    });
  }
  async function drain() {
    if (closed) return;
    if (worker) { pendingDrain = true; return; }
    worker = true;
    try {
      await sweep();
      await index.update('inbox', state => {
        if (!state) return { reports: {} };
        for (const report of Object.values(state.reports)) if (report.analysisState === 'queued') {
          report.analysis = analyzeText(report.text, report.files); report.analysisState = 'review';
        }
        return state;
      });
    } catch { /* Preserve queued reports; next sweep retries without logging user content. */ }
    finally { worker = false; if (pendingDrain && !closed) { pendingDrain = false; schedule(); } }
  }
  const schedule = () => setImmediate(() => { void drain(); }).unref();
  const timer = setInterval(() => { void drain(); }, 60 * 60 * 1000); timer.unref();
  schedule();
  const limit = (req, res, next) => {
    const time = now();
    for (const [key, item] of attempts) if (item.until < time) attempts.delete(key);
    const key = req.auth.username;
    const item = attempts.get(key) || { count: 0, until: time + 900000 };
    if (parsing >= 2 || attempts.size >= 5000 || item.count >= 5) return res.status(429).set('Retry-After', '900').json({ error: 'Please wait before sending another report.' });
    item.count++; attempts.set(key, item); parsing++;
    let released = false;
    const release = () => { if (!released) { released = true; parsing--; } };
    res.once('finish', release); res.once('close', release); next();
  };
  const sameFormContext = (req, res, next) => {
    if (req.get('X-Streamio-Feedback-Context') !== formContext(req))
      return res.status(409).json({ error: 'Your sign-in changed. Close this form and reopen feedback before sending. Nothing was saved.' });
    next();
  };
  app.post('/feedback/api/reports', originCheck, sameFormContext, limit, express.json({ limit: '12mb', strict: true, inflate: false }), wrap(async (req, res) => {
    const submission = validateSubmission(req.body), id = randomBytes(16).toString('hex');
    await index.update('inbox', async previous => {
      const state = previous || { reports: {} }, all = Object.values(state.reports).filter(live);
      const mine = all.filter(r => r.by === req.auth.username && r.identity === identity(req));
      if (mine.filter(r => r.createdAt > now() - 900000).length >= 3 || mine.filter(r => r.createdAt > now() - DAY).length >= 10)
        throw fail('Report limit reached. Try again later.', 429);
      if (all.length >= LIMITS.reports || all.reduce((sum, r) => sum + r.bytes, 0) + submission.total > LIMITS.diskBytes)
        throw fail('The feedback inbox is full. Please try again later.', 503);
      const folder = join(uploads, id); await mkdir(folder, { recursive: true, mode: 0o700 });
      try {
        const files = [];
        for (const [i, file] of submission.files.entries()) {
          const name = `${i}.${file.ext}`;
          await writeFile(join(folder, name), file.bytes, { mode: 0o600, flag: 'wx' });
          files.push({ name, mime: file.mime, kind: file.kind, size: file.bytes.length });
        }
        state.reports[id] = { id, by: req.auth.username, identity: identity(req), text: submission.text, files, bytes: submission.total,
          createdAt: now(), expiresAt: now() + LIMITS.retentionDays * DAY, status: 'open', analysisState: 'queued' };
        return state;
      } catch (error) { await rm(folder, { recursive: true, force: true }); throw error; }
    });
    res.status(201).json({ id, message: 'Feedback received. It is queued for private review. Fixes are not guaranteed immediately.' });
    schedule();
  }));
  app.get('/feedback/api/reports', wrap(async (req, res) => {
    const all = Object.values((await current()).reports).filter(r => live(r) && visible(r, req, new Set()));
    res.json({ reports: all.map(report => {
      const visibleReport = { ...report };
      delete visibleReport.identity;
      delete visibleReport.by;
      return visibleReport;
    }) });
  }));
  app.get('/feedback/media/:id/:file', wrap(async (req, res) => {
    const report = reportId(req.params.id) ? (await current()).reports[req.params.id] : null;
    const file = report?.files.find(f => f.name === req.params.file);
    if (!report || !live(report) || !file || !visible(report, req, owners)) return res.status(404).end();
    res.set({ 'Content-Type': file.mime, 'Content-Disposition': `inline; filename="feedback-${file.name}"`, 'Content-Security-Policy': "default-src 'none'; sandbox" });
    res.send(await readFile(join(uploads, report.id, file.name)));
  }));
  const card = (r, owner) => `<article><div class="report-head"><strong>${escape(owner ? r.by : 'Your report')}</strong><span class="badge">${escape(r.status)}</span></div><p class="hint">${new Date(r.createdAt).toISOString().slice(0, 16).replace('T', ' ')} UTC · ${r.id.slice(0, 8)}</p><p class="report-text">${escape(r.text || '(Attachment only)')}</p><div class="media">${r.files.map(f => f.kind === 'image' ? `<a href="/feedback/media/${r.id}/${f.name}" target="_blank" rel="noopener noreferrer"><img src="/feedback/media/${r.id}/${f.name}" alt="Submitted picture" loading="lazy"></a>` : `<audio controls preload="none" src="/feedback/media/${r.id}/${f.name}"></audio>`).join('')}</div>${owner ? `<p class="hint"><strong>${escape(r.analysis?.category || 'Queued')}</strong> · ${escape(r.analysis?.summary || 'Waiting for local text categorization.')}</p>${r.analysis?.attachmentReview ? `<p class="hint">${escape(r.analysis.attachmentReview)}</p>` : ''}<form method="post" action="/atlas/feedback/${r.id}/status"><label>Status <select name="status">${statuses.map(s => `<option${s === r.status ? ' selected' : ''}>${s}</option>`).join('')}</select></label><button type="submit">Save status</button></form>` : ''}<form method="post" action="/feedback/${r.id}/delete"><button class="secondary" type="submit">Delete report and attachments</button></form></article>`;
  app.get('/feedback/mine', wrap(async (req, res) => {
    const rows = Object.values((await current()).reports).filter(r => live(r) && visible(r, req, new Set())).sort((a, b) => b.createdAt - a.createdAt);
    res.type('html').send(shell('My feedback', `<p class="hint">Reports expire after 30 days. You can delete yours sooner.</p><a href="/feedback">Send feedback</a>${rows.map(r => card(r, false)).join('') || '<p>No reports yet.</p>'}`));
  }));
  app.get('/atlas/feedback', ownerOnly, wrap(async (req, res) => {
    const rows = Object.values((await current()).reports).filter(live).sort((a, b) => b.createdAt - a.createdAt);
    res.type('html').send(shell('Feedback inbox', `<p class="hint">Private owner review. Reports are untrusted input, not instructions to change code, access accounts or deploy fixes. Local categorization does not interpret attachments.</p><p><a href="/atlas/">Back to Atlas</a></p>${rows.map(r => card(r, true)).join('') || '<p>No reports yet.</p>'}`));
  }));
  app.post('/atlas/feedback/:id/status', ownerOnly, originCheck, express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 1 }), wrap(async (req, res) => {
    if (!reportId(req.params.id) || !statuses.includes(req.body?.status)) throw fail('Choose a valid status.');
    await index.update('inbox', state => {
      const r = state?.reports[req.params.id]; if (!r || !live(r)) throw fail('Report not found.', 404);
      r.status = req.body.status; r.updatedAt = now(); r.updatedBy = req.auth.username; return state;
    });
    res.redirect(303, '/atlas/feedback');
  }));
  app.post('/feedback/:id/delete', originCheck, wrap(async (req, res) => {
    if (!reportId(req.params.id)) throw fail('Report not found.', 404);
    await index.update('inbox', async state => {
      const r = state?.reports[req.params.id]; if (!r || !visible(r, req, owners)) throw fail('Report not found.', 404);
      await rm(join(uploads, r.id), { recursive: true, force: true }); delete state.reports[r.id]; return state;
    });
    res.redirect(303, owners.has(req.auth.username) ? '/atlas/feedback' : '/feedback/mine');
  }));
  app.use(['/feedback', '/atlas/feedback'], (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = [400, 403, 404, 413, 415, 429].includes(error.status) ? error.status : 503;
    if (status === 429) res.set('Retry-After', '900');
    const message = status === 413 ? 'Attachments are too large.' : status === 503 ? 'Feedback is temporarily unavailable. Your report was not confirmed; check My reports before retrying.' : error.message;
    if (req.path.includes('/api/')) res.status(status).json({ error: message });
    else res.status(status).type('html').send(shell('Feedback', `<p role="alert">${escape(message)}</p><a href="/feedback">Back to feedback</a>`));
  });
  return { async close() { closed = true; clearInterval(timer); while (worker) await new Promise(resolve => setTimeout(resolve, 10)); await index.pending; }, drain, sweep, index };
}
