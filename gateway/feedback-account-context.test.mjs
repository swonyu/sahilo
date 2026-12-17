import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createGateway} from './server.mjs';
import {UserStore,passwordHash} from './store.mjs';
test('mounted feedback binds draft context to account, revision and session before parsing or storing', async () => {
const dir=await mkdtemp(join(tmpdir(),'streamio-independent-security-'));
const origin='https://streamio.test';
const store=new UserStore(join(dir,'users.json'));
const password='Synthetic-security-test-only-123';
for(const user of ['owner','alice','bob'])await store.update(user,async()=>({...await passwordHash(password),revision:randomBytes(16).toString('hex'),profileMarker:randomBytes(32).toString('base64url')}));
await writeFile(join(dir,'site-addons.json'),'[]');
let upstreamCalls=0;
const upstream=http.createServer((req,res)=>{upstreamCalls++;res.writeHead(599);res.end('unexpected upstream');});
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(`http://127.0.0.1:${s.address().port}`)));
const upstreamURL=await listen(upstream);
const {server,settle}=createGateway({publicOrigin:origin,usersFile:store.filename,addonsFile:join(dir,'site-addons.json'),sessionsFile:join(dir,'sessions.json'),atlasUsers:['owner'],directWeb:true,webTarget:upstreamURL,serverTarget:upstreamURL,recoveryMailer:{enabled:false}});
const base=await listen(server);
let checks=0;const eq=(a,b)=>{assert.equal(a,b);checks++;};
const req=(path,{method='GET',cookie,body,contentType='application/json',site=origin,headers={}}={})=>new Promise((resolve,reject)=>{const q=http.request(base+path,{method,headers:{host:'streamio.test',accept:'application/json',origin:site,...(cookie?{cookie}:{}),...(body?{'content-type':contentType}:{}),...headers}},r=>{const chunks=[];r.on('data',b=>chunks.push(b));r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,text:Buffer.concat(chunks).toString(),json:()=>JSON.parse(Buffer.concat(chunks).toString())}));});q.on('error',reject);q.end(body);});
const post=(path,cookie,body,extra={})=>req(path,{method:'POST',cookie,body:JSON.stringify(body),...extra});
const login=async username=>{const r=await req('/login',{method:'POST',contentType:'application/x-www-form-urlencoded',body:new URLSearchParams({username,password}).toString()});eq(r.status,303);return r.headers['set-cookie'][0].split(';')[0];};
try {
 const alice=await login('alice'), bob=await login('bob');
 const context=async cookie=>{const page=await req('/feedback?embed=1',{cookie});eq(page.status,200);const value=/data-context="([a-f0-9]{64})"/.exec(page.text)?.[1];assert.match(value||'',/^[a-f0-9]{64}$/);return value;};
 const a=await context(alice),b=await context(bob);assert.notEqual(a,b);
 const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082','hex');
 const payload={text:'Synthetic private draft chosen while Alice was signed in',consent:true,files:[{kind:'image',data:png.toString('base64')}]};
 const submit=(cookie,ctx,body=JSON.stringify(payload))=>req('/feedback/api/reports',{method:'POST',cookie,body,headers:ctx===undefined?{}:{'X-Streamio-Feedback-Context':ctx}});
 for(const bad of [undefined,'','malformed','f'.repeat(64)]) {
   eq((await submit(alice,bad)).status,409);
   eq((await submit(alice,bad,'not JSON')).status,409); // context guard must precede JSON parsing
 }
 eq((await submit(undefined,a)).status,401); // context never authenticates a caller
 eq((await submit(bob,a)).status,409); // stale Alice form with new Bob browser cookie
 eq((await submit(alice,b)).status,409);
 eq((await req('/feedback/api/reports',{cookie:alice})).json().reports.length,0);
 eq((await req('/feedback/api/reports',{cookie:bob})).json().reports.length,0);
 const fresh=await submit(bob,b);eq(fresh.status,201);const id=fresh.json().id;
 eq((await req(`/feedback/media/${id}/0.png`,{cookie:bob})).status,200);
 eq((await req(`/feedback/media/${id}/0.png`,{cookie:alice})).status,404);
 const secondAlice=await login('alice'),a2=await context(secondAlice);assert.notEqual(a2,a);
 eq((await submit(secondAlice,a)).status,409); // same account, replacement session
 await store.update('alice',user=>({...user,revision:randomBytes(16).toString('hex')}));
 eq((await submit(secondAlice,a2)).status,401); // changed revision revokes old session first
 const thirdAlice=await login('alice'),a3=await context(thirdAlice);assert.notEqual(a3,a2);
 eq((await submit(thirdAlice,a2)).status,409);
 eq((await req('/feedback/api/reports',{cookie:thirdAlice})).json().reports.length,0);
 eq((await submit(thirdAlice,a3)).status,201);
 eq((await req('/feedback/api/reports',{cookie:thirdAlice})).json().reports.length,1);
 eq((await req('/feedback/api/reports',{cookie:bob})).json().reports.length,1);
 eq(upstreamCalls,0);
} finally {server.closeAllConnections();await new Promise(r=>server.close(r));upstream.closeAllConnections();await new Promise(r=>upstream.close(r));await settle();await rm(dir,{recursive:true,force:true});}
});
