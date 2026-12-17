import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtemp, rm, stat, mkdir, copyFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mountFeedback, validateSubmission, sniff, analyzeText, LIMITS } from './feedback.mjs';
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082', 'hex');
const payload = (text = 'Sometimes there is no sound') => ({ text, consent: true, files: [] });
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'feedback-test-')); let clock = Date.now();
  const app = express();
  app.use((req, _res, next) => { const name = req.headers['x-user']; if (name) req.auth = { username: name, revision: req.headers['x-identity'] || name, accountId: req.headers['x-identity'] || name }; next(); });
  const mod = mountFeedback(app, { requireAuth: (req, res, next) => req.auth ? next() : res.status(401).end(),
    originCheck: (req, res, next) => req.headers.origin === 'https://streamio.test' ? next() : res.status(403).end(),
    owners: new Set(['owner']), dataDirectory: dir, now: () => clock });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, { user = 'alice', method = 'GET', body, origin = 'https://streamio.test', headers = {}, rawBody, ...rest } = {}) => {
    const identityHeaders = { ...(user ? { 'x-user': user } : {}), ...headers };
    if (method === 'POST' && path === '/feedback/api/reports' && !Object.hasOwn(headers, 'X-Streamio-Feedback-Context')) {
      const page = await (await fetch(url + '/feedback', { headers: identityHeaders })).text();
      headers = { ...headers, 'X-Streamio-Feedback-Context': /data-context="([a-f0-9]{64})"/.exec(page)?.[1] || '' };
    }
    return fetch(url + path, { method,
      headers: { ...(user ? { 'x-user': user } : {}), Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: rawBody ?? (body ? JSON.stringify(body) : undefined), ...rest });
  };
  t.after(async () => { await mod.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  return { ...mod, request, dir, advance: ms => { clock += ms; } };
}
test('validates privacy consent, missing content and text cap', () => {
  assert.throws(() => validateSubmission({ ...payload(), consent: false }), /privacy/);
  assert.throws(() => validateSubmission(payload('')), /Write/);
  assert.throws(() => validateSubmission(payload('a'.repeat(4001))), /4,000/);
  assert.equal(validateSubmission(payload('  hello  ')).text, 'hello');
});
test('sniffs bytes, rejects SVG/HTML and attachment masquerading', () => {
  assert.equal(sniff(png).mime, 'image/png');
  assert.throws(() => sniff(Buffer.from('<svg onload=alert(1)>')), /Use PNG/);
  assert.throws(() => validateSubmission({ ...payload(), files: [{ kind: 'voice', data: png.toString('base64') }] }), /Pictures/);
  assert.throws(() => validateSubmission({ ...payload(), files: [{ kind: 'image', data: '%%%=' }] }), /Invalid/);
  const huge = Buffer.from(png); huge.writeUInt32BE(999999, 16); assert.throws(() => sniff(huge), /dimensions/);
});
test('enforces file counts and sizes', () => {
  assert.throws(() => validateSubmission({ ...payload(), files: Array.from({ length: 3 }, () => ({ kind: 'image', data: png.toString('base64') })) }), /two pictures/);
  const large = Buffer.concat([png, Buffer.alloc(LIMITS.imageBytes)]);
  assert.throws(() => validateSubmission({ ...payload(), files: [{ kind: 'image', data: large.toString('base64') }] }), /2 MB/);
});
test('local categorization is explicit, attachment interpretation is not fabricated', () => {
  const result = analyzeText('No sound', [{ kind: 'voice' }]);
  assert.equal(result.category, 'Audio'); assert.equal(result.method, 'local-rules');
  assert.match(result.attachmentReview, /not been automatically/);
});
test('requires authentication for form, assets, API and owner inbox', async t => {
  const { request } = await setup(t);
  for (const path of ['/feedback', '/feedback/assets/feedback.js', '/feedback/api/reports', '/atlas/feedback']) assert.equal((await request(path, { user: null })).status, 401);
  assert.equal((await request('/atlas/feedback')).status, 403);
});
test('origin validation happens before submission and state mutation', async t => {
  const { request } = await setup(t);
  assert.equal((await request('/feedback/api/reports', { method: 'POST', body: payload(), origin: 'https://evil.test' })).status, 403);
  assert.deepEqual((await (await request('/feedback/api/reports')).json()).reports, []);
});
test('accepts report, runs async categorization and isolates account/media access', async t => {
  const { request, drain, dir } = await setup(t);
  const response = await request('/feedback/api/reports', { method: 'POST', body: { ...payload(), files: [{ kind: 'image', data: png.toString('base64') }] } });
  assert.equal(response.status, 201); const { id } = await response.json();
  await new Promise(resolve => setTimeout(resolve, 50)); await drain();
  const own = await (await request('/feedback/api/reports')).json(); assert.equal(own.reports.length, 1); assert.equal(own.reports[0].analysis.category, 'Audio');
  assert.equal(own.reports[0].identity, undefined);
  assert.equal((await request(`/feedback/media/${id}/0.png`, { user: 'bob' })).status, 404);
  assert.equal((await request(`/feedback/media/${id}/0.png`, { headers: { 'x-identity': 'new-alice-account' } })).status, 404);
  assert.equal((await request(`/feedback/media/${id}/0.png`, { user: 'owner' })).status, 200);
  const media = await request(`/feedback/media/${id}/0.png`); assert.equal(media.headers.get('x-content-type-options'), 'nosniff'); assert.equal(media.headers.get('cache-control'), 'no-store');
  assert.equal((await stat(join(dir, 'feedback', 'uploads', id, '0.png'))).mode & 0o777, 0o600);
  assert.equal((await (await request('/feedback/api/reports', { user: 'bob' })).json()).reports.length, 0);
});
test('owner review escapes untrusted report content and records a permitted status', async t => {
  const { request } = await setup(t);
  const { id } = await (await request('/feedback/api/reports', { method: 'POST', body: payload('<script>alert(1)</script>') })).json();
  const page = await (await request('/atlas/feedback', { user: 'owner' })).text();
  assert.match(page, /&lt;script&gt;/); assert.doesNotMatch(page, /<script>alert/);
  const response = await request(`/atlas/feedback/${id}/status`, { user: 'owner', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual', body: undefined });
  assert.equal(response.status, 400);
  assert.equal((await request(`/atlas/feedback/${id}/status`, { user: 'owner', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, rawBody: 'status=investigating', redirect: 'manual' })).status, 303);
  assert.equal((await (await request('/feedback/api/reports')).json()).reports[0].status, 'investigating');
  assert.equal((await request(`/atlas/feedback/${id}/status`, { method: 'POST' })).status, 403);
});
test('durable per-account quota limits accepted reports', async t => {
  const { request } = await setup(t);
  for (let i = 0; i < 3; i++) assert.equal((await request('/feedback/api/reports', { method: 'POST', body: payload() })).status, 201);
  const r = await request('/feedback/api/reports', { method: 'POST', body: payload() }); assert.equal(r.status, 429);
});
test('report owner can delete attachments; another account cannot', async t => {
  const { request, dir } = await setup(t);
  const { id } = await (await request('/feedback/api/reports', { method: 'POST', body: { ...payload(), files: [{ kind: 'image', data: png.toString('base64') }] } })).json();
  assert.equal((await request(`/feedback/${id}/delete`, { method: 'POST', user: 'bob', redirect: 'manual' })).status, 404);
  assert.equal((await request(`/feedback/${id}/delete`, { method: 'POST', redirect: 'manual' })).status, 303);
  await assert.rejects(stat(join(dir, 'feedback', 'uploads', id)), /ENOENT/);
});
test('expired reports are inaccessible before hourly purge, then files are removed', async t => {
  const { request, advance, sweep, dir } = await setup(t);
  const { id } = await (await request('/feedback/api/reports', { method: 'POST', body: { ...payload(), files: [{ kind: 'image', data: png.toString('base64') }] } })).json();
  advance(31 * 86400000);
  assert.equal((await request(`/feedback/media/${id}/0.png`)).status, 404);
  await sweep(); await assert.rejects(stat(join(dir, 'feedback', 'uploads', id)), /ENOENT/);
});
test('form discloses retention, recording consent, private review and no immediate-fix promise', async t => {
  const { request } = await setup(t); const response = await request('/feedback?embed=1'); const text = await response.text();
  assert.match(text, /30 days/); assert.match(text, /not guaranteed immediately/); assert.match(text, /No browsing history/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.equal(response.headers.get('permissions-policy'), 'microphone=(self), camera=(), geolocation=()');
});

test('feedback serves only allowed assets/media from checkouts and data with hidden ancestors', async t => {
  const root=await mkdtemp(join(tmpdir(),'feedback-hidden-'));
  const hidden=join(root,'.checkout'),assets=join(hidden,'feedback-assets');
  const gateway=dirname(fileURLToPath(import.meta.url));
  await mkdir(assets,{recursive:true});
  await symlink(join(gateway,'node_modules'),join(root,'node_modules'),'dir');
  for(const name of ['feedback.mjs','store.mjs'])await copyFile(join(gateway,name),join(hidden,name));
  for(const name of ['feedback.js','feedback.css','feedback-icon.svg'])await copyFile(join(gateway,'feedback-assets',name),join(assets,name));
  const { mountFeedback: mountHidden }=await import(pathToFileURL(join(hidden,'feedback.mjs')));
  const app=express();
  app.use((req,_res,next)=>{const username=req.get('x-user');if(username)req.auth={username,accountId:username};next();});
  const mod=mountHidden(app,{requireAuth:(req,res,next)=>req.auth?next():res.status(401).end(),originCheck:(_req,_res,next)=>next(),owners:new Set(),dataDirectory:join(root,'.private-data')});
  const server=await new Promise(resolve=>{const value=app.listen(0,'127.0.0.1',()=>resolve(value));});
  const base=`http://127.0.0.1:${server.address().port}`;
  const request=(path,options={})=>fetch(base+path,{...options,headers:{'x-user':'alice',...options.headers}});
  try {
    await t.test('public asset allowlist is resolved relative to its fixed root',async()=>{
      for(const name of ['feedback.js','feedback.css','feedback-icon.svg'])assert.equal((await request('/feedback/assets/'+name)).status,200,name);
      for(const name of ['.env','store.mjs','%2e%2e%2fstore.mjs'])assert.equal((await request('/feedback/assets/'+name)).status,404,name);
      assert.equal((await fetch(base+'/feedback/assets/feedback.js')).status,401);
    });
    await t.test('private upload delivery retains account isolation and does not depend on parent names',async()=>{
      const page=await (await request('/feedback')).text();
      const context=/data-context="([a-f0-9]{64})"/.exec(page)[1];
      const response=await request('/feedback/api/reports',{method:'POST',headers:{'Content-Type':'application/json','X-Streamio-Feedback-Context':context},body:JSON.stringify({...payload(),files:[{kind:'image',data:png.toString('base64')}]})});
      assert.equal(response.status,201);const {id}=await response.json();
      const media=`/feedback/media/${id}/0.png`;
      assert.equal((await request(media)).status,200);
      assert.equal((await request(media,{headers:{'x-user':'bob'}})).status,404);
      assert.equal((await fetch(base+media)).status,401);
      assert.equal((await request(`/feedback/media/${id}/not-listed.png`)).status,404);
    });
  } finally {await mod.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
