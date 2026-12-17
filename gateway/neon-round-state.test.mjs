import test from 'node:test';
import assert from 'node:assert/strict';
import { createNeonRoundStateHandler } from './neon-round-state.mjs';
const NOW = 1794236400000;
const snapshot = () => ({ schemaVersion: 1, serverNow: NOW, privateData: 'must not forward', round: {
  id: '2026-11-09', opensAt: NOW - 100, closesAt: NOW + 100, status: 'open', timingManaged: true,
  announcedAt: null, nextNomineesVisibleAt: null, winnerId: null, winnerBasis: null,
  candidates: ['A','B','C'].map(x => ({ id: x.repeat(22), name: 'Fixture '+x, artist: 'Fixture',
    url: 'https://open.spotify.com/track/'+x.repeat(22), albumCoverUrl: null, votes: 5 }))
} });
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
async function request(handler) {
  const result = { status: 200, headers: {} };
  const res = { set(values) { Object.assign(result.headers, values); return this; }, status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; } };
  await handler({ headers: { Cookie: 'never-forward', Authorization: 'never-forward' } }, res); return result;
}
test('disabled round proxy makes no upstream calls', async () => {
  const h=createNeonRoundStateHandler({fetchImpl:()=>{throw Error('unexpected');},wallNow:()=>NOW});
  const r=await request(h); assert.equal(r.status,200); assert.equal(r.body.round,null); assert.match(r.headers['Cache-Control'],/no-store/);
});
test('proxy uses fixed side-effect-free feed without identity; strips private fields', async () => {
  const h=createNeonRoundStateHandler({enabled:true,monotonic:()=>0,wallNow:()=>NOW,fetchImpl:async(url,options)=>{
    assert.equal(url,'https://events.invalid/api/round-state'); assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error'); assert.equal(options.cache,'no-store'); assert.deepEqual(options.headers,{Accept:'application/json'}); return json(snapshot());
  }});
  const r=await request(h); assert.equal(r.status,200); assert.equal(r.body.round.candidates.length,3);
  assert.ok(!JSON.stringify(r.body).includes('private')); assert.ok(!JSON.stringify(r.body).includes('votes'));
});
test('network elapsed closes voting without finalizing', async()=>{
  let mono=0; const h=createNeonRoundStateHandler({enabled:true,monotonic:()=>mono,wallNow:()=>NOW,fetchImpl:async()=>{mono=150; return json(snapshot());}});
  const r=await request(h); assert.equal(r.body.round.status,'closed'); assert.equal(r.body.round.winnerId,null);
});
test('singleflight cache expires and failure never falls back to prior nominees', async()=>{
  let mono=0,wall=NOW,resolve,calls=0; const h=createNeonRoundStateHandler({enabled:true,monotonic:()=>mono,wallNow:()=>wall,
    fetchImpl:()=>{calls++;return new Promise(r=>{resolve=r;});}});
  const a=request(h),b=request(h); assert.equal(calls,1); resolve(json(snapshot())); await Promise.all([a,b]);
  await request(h);assert.equal(calls,1); mono=10000; wall+=10000; const c=request(h);resolve(new Response('private error',{status:503}));
  const r=await c;assert.equal(r.status,503);assert.equal(r.body.round,null);
});
test('invalid, future, oversized, wrong-type and failed feeds fail closed',async()=>{
  const future=snapshot(); future.round.opensAt=NOW+1;
  for(const fetchImpl of [()=>json({schemaVersion:2}),()=>json(future),()=>new Response('<html>login</html>'),
    ()=>new Response('x'.repeat(17000),{headers:{'content-type':'application/json'}}),()=>{throw Error('private');}]){
    const r=await request(createNeonRoundStateHandler({enabled:true,fetchImpl,wallNow:()=>NOW}));assert.equal(r.status,503);assert.equal(r.body.round,null);
  }
});
test('timeout aborts upstream and no upstream error is exposed',async()=>{
  let aborted=false; const h=createNeonRoundStateHandler({enabled:true,timeoutMs:5,fetchImpl:(_url,{signal})=>new Promise((_r,reject)=>{
    signal.addEventListener('abort',()=>{aborted=true;reject(Error('private'));});})});
  const r=await request(h);assert.equal(aborted,true);assert.equal(r.status,503);assert.ok(!JSON.stringify(r.body).includes('private'));
});
