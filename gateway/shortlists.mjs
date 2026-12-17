import express from 'express';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { UserStore } from './store.mjs';

const TTL = 24 * 60 * 60 * 1000;
const fail = (message = 'This invitation is invalid or expired.', status = 400) => Object.assign(Error(message), { status });
const movieId = (id) => typeof id === 'string' && /^tt\d{1,12}$/.test(id);
const choices = (ids, movies) => {
  if (!Array.isArray(ids) || ids.length > 5 || new Set(ids).size !== ids.length || ids.some(id => !movies.some(movie => movie.id === id))) throw fail('Select only movies in this invitation.');
  return ids;
};
export function normalizeShortlist(movies) {
  if (!Array.isArray(movies) || movies.length !== 5 || new Set(movies.map(movie => movie?.id)).size !== 5) throw fail('Choose exactly five different movies.');
  return movies.map(movie => {
    if (!movie || !movieId(movie.id) || typeof movie.name !== 'string' || !movie.name.trim() || movie.name.length > 200) throw fail('Invalid movie selection.');
    // No caller URLs, provider credentials, private metadata, descriptions, or history enter a guest invite.
    return { id: movie.id, name: movie.name.trim(), poster: `https://images.metahub.space/poster/medium/${movie.id}/img` };
  });
}
export function sealInvite(payload, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('streamio-shortlist-v1'));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
}
export function openInvite(token, key, now = Date.now()) {
  try {
    if (typeof token !== 'string' || token.length > 12000 || !/^[\w-]{50,}$/.test(token)) throw fail();
    const bytes = Buffer.from(token, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from('streamio-shortlist-v1'));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const invite = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
    if (invite.v !== 1 || !/^[a-f0-9]{64}$/.test(invite.owner) || !Number.isFinite(invite.expiresAt) || invite.expiresAt <= now || invite.expiresAt > now + TTL) throw fail();
    normalizeShortlist(invite.movies);
    choices(invite.yes, invite.movies);
    return invite;
  } catch { throw fail(); }
}
const scriptJSON = value => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
// Same ballot works as a public isolated page or a portable local HTML file. No library/API session is embedded.
export function ballotHTML(offline = null) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Five movies · Vote together</title><style>body{font:17px system-ui;background:#151526;color:#f5f5ff;max-width:850px;margin:auto;padding:28px}button,input,textarea{font:inherit}button{min-height:44px;padding:10px 18px;background:#ded4ff;color:#21173d;border:0;border-radius:10px}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid #ffcb70;outline-offset:3px}#movies{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:18px}label{display:grid;gap:8px;align-content:start;cursor:pointer}img{width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:12px;background:#303047}input{width:22px;height:22px}textarea{box-sizing:border-box;width:100%;min-height:140px}p{line-height:1.5}#send{margin:24px 0}small{color:#c7c1d6}</style><h1>Five movies, one shared pick</h1><p>Choose every movie you would enjoy. Only these five titles are shared. No sign-in, library, or watch history is accessible.</p><p id="status" role="status" aria-live="polite">Opening invitation…</p><form id="ballot"><div id="movies"></div><button id="send" disabled>Reveal shared picks</button></form><section id="reply" hidden><h2>Your response</h2><p>Send this response code back to the inviter. They can paste it into Discover → Pick with a friend.</p><textarea id="code" readonly aria-label="Response code"></textarea><button id="copy" type="button">Copy response</button></section><script>
const portable=${scriptJSON(offline)};
const token=portable?portable.token:location.hash.slice(1);
if(!portable)history.replaceState(null,'',location.pathname);
let invite;
const status=document.getElementById('status');
const send=document.getElementById('send');
async function post(path,body){const response=await fetch(path,{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Error(data.message||'Invitation unavailable.');return data;}
function show(data){invite=data;if(Date.now()>=data.expiresAt)throw Error('This invitation has expired.');status.textContent='Expires '+new Date(data.expiresAt).toLocaleString()+'. '+(portable?'Portable ballot: send your response back to reveal the overlap.':'Your vote applies only to this invitation.');send.textContent=portable?'Create response code':'Reveal shared picks';for(const movie of data.movies){const label=document.createElement('label');const image=document.createElement('img');image.src=movie.poster;image.alt='';image.referrerPolicy='no-referrer';image.loading='lazy';image.onerror=()=>image.remove();const name=document.createElement('span');name.textContent=movie.name;const box=document.createElement('input');box.type='checkbox';box.value=movie.id;box.name='movie';label.append(image,name,box);document.getElementById('movies').append(label);}send.disabled=false;}
Promise.resolve(portable||post('/shortlist/inspect',{token})).then(show).catch(error=>status.textContent=error.message);
document.getElementById('ballot').onsubmit=async(event)=>{event.preventDefault();if(!invite||Date.now()>=invite.expiresAt){status.textContent='This invitation has expired.';send.disabled=true;return;}const yes=Array.from(document.querySelectorAll('input:checked')).map(input=>input.value);const receipt={v:1,token,yes};send.disabled=true;try{if(!portable){const result=await post('/shortlist/vote',receipt);status.textContent=result.overlap.length?'You both picked: '+result.overlap.map(movie=>movie.name).join(', '):'No shared picks this round. Try another shortlist.';}else status.textContent='Response ready. The inviter will reveal your shared picks.';document.getElementById('code').value=JSON.stringify(receipt);document.getElementById('reply').hidden=false;}catch(error){status.textContent=error.message;}finally{send.disabled=false;}};
document.getElementById('copy').onclick=async()=>{try{await navigator.clipboard.writeText(document.getElementById('code').value);status.textContent='Response copied.';}catch{document.getElementById('code').select();status.textContent='Select and copy the response code.';}};
</script></html>`;
}
export function mountShortlists(app, { requireAuth, originCheck, dataDirectory, now = () => Date.now() }) {
  const keys = new UserStore(join(dataDirectory, 'shortlist-key.json'));
  let keyPromise;
  const key = () => {
    if (!keyPromise) keyPromise = keys.update('shortlist', previous => previous || { key: randomBytes(32).toString('hex') })
      .then(record => Buffer.from(record.key, 'hex')).catch(error => { keyPromise = null; throw error; });
    return keyPromise;
  };
  const run = action => async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    try { await action(req, res); }
    catch (error) { res.status(error.status || 503).json({ message: error.status ? error.message : 'Invitations are temporarily unavailable.' }); }
  };
  // ponytail: 300 requests/minute per process; use the shared limiter if invitation traffic needs per-client quotas.
  let count = 0, windowStart = now();
  const limit = (_req, res, next) => {
    if (now() - windowStart >= 60000) { count = 0; windowStart = now(); }
    if (++count > 300) return res.status(429).set('Retry-After', '60').json({ message: 'Please retry shortly.' });
    next();
  };
  const json = express.json({ limit: '16kb', strict: true });
  app.get('/shortlist', limit, (_req, res) => res.set({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://images.metahub.space; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }).type('html').send(ballotHTML()));
  app.post('/account/shortlists', requireAuth, originCheck, limit, json, run(async (req, res) => {
    if (req.headers['x-streamio-account'] !== req.auth.accountId) throw fail('Your account changed. Reload to continue.', 409);
    const movies = normalizeShortlist(req.body?.movies);
    const yes = choices(req.body?.yes, movies);
    const expiresAt = now() + TTL;
    const token = sealInvite({ v: 1, owner: req.auth.accountId, expiresAt, movies, yes, nonce: randomBytes(16).toString('hex') }, await key());
    const portable = { token, movies, expiresAt };
    res.json({ token, movies, expiresAt, href: `/shortlist#${token}`, html: ballotHTML(portable) });
  }));
  app.post('/shortlist/inspect', originCheck, limit, json, run(async (req, res) => {
    const invite = openInvite(req.body?.token, await key(), now());
    res.json({ movies: invite.movies, expiresAt: invite.expiresAt });
  }));
  const result = async (req, res, ownerOnly) => {
    const invite = openInvite(req.body?.token, await key(), now());
    if (ownerOnly && (invite.owner !== req.auth.accountId || req.headers['x-streamio-account'] !== req.auth.accountId)) throw fail('This response belongs to another account.', 403);
    const yes = choices(req.body?.yes, invite.movies);
    res.json({ movies: invite.movies, overlap: invite.movies.filter(movie => yes.includes(movie.id) && invite.yes.includes(movie.id)), expiresAt: invite.expiresAt });
  };
  app.post('/shortlist/vote', originCheck, limit, json, run((req, res) => result(req, res, false)));
  app.post('/account/shortlists/result', requireAuth, originCheck, limit, json, run((req, res) => result(req, res, true)));
}
