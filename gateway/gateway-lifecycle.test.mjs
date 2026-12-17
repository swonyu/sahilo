// Deterministic, isolated lifecycle barriers. No live process, provider or user data.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fork } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const origin='https://lifecycle.test', password='Synthetic-lifecycle-password-123';
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
async function fixture(){
  const dir=await mkdtemp(join(tmpdir(),'gateway-lifecycle-'));
  const usersFile=join(dir,'users.json'),addonsFile=join(dir,'addons.json');
  const store=new UserStore(usersFile);await store.update('reader',async()=>({...await passwordHash(password),revision:'fixture-revision',profileMarker:'fixture-profile'}));
  await writeFile(addonsFile,'[]');
  const entered=deferred(),release=deferred(),initialDrain=deferred(),jobs=[];
  const originalUpdate=UserStore.prototype.update;let calls=0;
  UserStore.prototype.update=function(key,operation){
    if(this.filename!==join(dir,'feedback/index.json'))return originalUpdate.call(this,key,operation);
    const nth=++calls;
    const job=originalUpdate.call(this,key,async previous=>{if(nth===1){entered.resolve();await release.promise;}return operation(previous);});
    jobs.push(job);if(nth===2)job.then(initialDrain.resolve,initialDrain.reject);return job;
  };
  const instance=createGateway({publicOrigin:origin,privateOrigin:'',usersFile,addonsFile,sessionsFile:join(dir,'sessions.json'),secureCookie:false,directWeb:true,
    atlasUsers:[],webTarget:'http://127.0.0.1:9',serverTarget:'http://127.0.0.1:9',recoveryMailer:{enabled:false},readHost:async()=>({})});
  await new Promise(resolve=>instance.server.listen(0,'127.0.0.1',resolve));
  await entered.promise;
  const request=(path,{method='GET',body,cookie,headers={}}={})=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:instance.server.address().port,path,method,headers:{host:'lifecycle.test',origin,accept:'application/json',...(cookie?{cookie}:{}),...headers}},res=>{const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));});req.on('error',reject);req.end(body);
  });
  const login=async(remember=false)=>{const r=await request('/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'reader',password,...(remember?{remember:'1'}:{})}).toString()});assert.equal(r.status,303);return r.headers['set-cookie'].find(x=>x.startsWith('stremio_session=')).split(';')[0];};
  return{...instance,dir,release,initialDrain,request,login,async cleanup(){release.resolve();if(instance.server.listening)await close(instance.server);await initialDrain.promise;let observed=-1;while(observed!==jobs.length){observed=jobs.length;await Promise.allSettled(jobs);await turn();}await instance.settle();UserStore.prototype.update=originalUpdate;await rm(dir,{recursive:true,force:true});}};
}
test('close then settle waits for a controlled feedback write before immediate cleanup',{timeout:10000},async()=>{
  const f=await fixture();
  try{
    // Settle while running must remain a non-closing session flush, even while
    // unrelated feedback work is deliberately blocked.
    await f.settle();assert.equal(f.server.listening,true);
    await close(f.server);let finished=false;
    const settling=f.settle().then(()=>{finished=true;});await turn();
    assert.equal(finished,false,'settle returned before the held feedback write completed');
    f.release.resolve();await settling;
    const saved=JSON.parse(await readFile(join(f.dir,'feedback/index.json'),'utf8'));
    assert.deepEqual(saved.users.inbox.reports,{});
  }finally{await f.cleanup();}
});
test('settle while serving does not stop feedback processing',{timeout:10000},async()=>{
  const f=await fixture();
  try{
    await f.settle();f.release.resolve();await f.initialDrain.promise;
    const cookie=await f.login(),form=await f.request('/feedback',{cookie});
    const context=/data-context="([a-f0-9]{64})"/.exec(form.text)?.[1];assert.ok(context);
    const result=await f.request('/feedback/api/reports',{method:'POST',cookie,headers:{'content-type':'application/json','X-Streamio-Feedback-Context':context},body:JSON.stringify({text:'Synthetic no sound',consent:true,files:[]})});
    assert.equal(result.status,201);await f.settle();assert.equal(f.server.listening,true);
    // Wait on actual store jobs and event-loop barriers, not elapsed time.
    await turn();await turn();
    const mine=await f.request('/feedback/api/reports',{cookie});assert.equal(JSON.parse(mine.text).reports.length,1);
  }finally{await f.cleanup();}
});
test('closing preserves a pending remembered-session save before clearing memory',{timeout:10000},async()=>{
  const f=await fixture();const nativeSetTimeout=globalThis.setTimeout;
  try{
    await f.settle();
    // Hold only this fixture's 200ms persistence debounce until settle explicitly
    // flushes it. This avoids relying on a wall-clock race or arbitrary sleep.
    globalThis.setTimeout=(callback,ms,...args)=>nativeSetTimeout(callback,ms===200?60000:ms,...args);
    const cookie=await f.login(true);globalThis.setTimeout=nativeSetTimeout;
    const token=cookie.slice(cookie.indexOf('=')+1),key=createHash('sha256').update(token).digest('hex');
    await close(f.server);const settling=f.settle();f.release.resolve();await settling;
    const saved=JSON.parse(await readFile(join(f.dir,'sessions.json'),'utf8'));
    assert.equal(saved.sessions[key]?.username,'reader','pending remembered session was cleared before persistence');
    assert.equal(Object.values(saved.sessions).length,1);
  }finally{globalThis.setTimeout=nativeSetTimeout;await f.cleanup();}
});
for(const signal of ['SIGTERM','SIGINT'])test(`CLI ${signal} awaits feedback completion before exit`,{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'gateway-cli-lifecycle-'));
  const preload=join(dir,'barrier.mjs'),serverFile=fileURLToPath(new URL('./server.mjs',import.meta.url));
  const storeURL=new URL('./store.mjs',import.meta.url).href;
  await writeFile(preload,`import {UserStore} from ${JSON.stringify(storeURL)};
import {Server} from 'node:http';
// Exercise the CLI's shutdown path without publishing its synthetic fixture
// on the local network. This changes only the child test process, not runtime
// configuration or the production listener. Assert the expected CLI call.
const originalListen=Server.prototype.listen;
Server.prototype.listen=function(port,host,callback){
 if(port!==0 || host!=='127.0.0.1')throw new Error('Unexpected test listener');
 return originalListen.call(this,port,'127.0.0.1',()=>{
  if(this.address().address!=='127.0.0.1')throw new Error('Test listener escaped loopback');
  callback();
 });
};
const original=UserStore.prototype.update;
let release;const gate=new Promise(resolve=>{release=resolve});let first=true;
process.on('message',message=>{if(message==='release')release();});
UserStore.prototype.update=function(key,operation){
 if(first && this.filename===${JSON.stringify(join(dir,'feedback/index.json'))}){
  first=false;return original.call(this,key,async previous=>{process.send({type:'write-entered'});await gate;return operation(previous)});
 }return original.call(this,key,operation);
};
process.once(${JSON.stringify(signal)},()=>setImmediate(()=>process.send({type:'signal-observed'})));
`);
  await writeFile(join(dir,'addons.json'),'[]');
  const child=fork(serverFile,[],{execPath:process.execPath,execArgv:['--max-old-space-size=256','--import',preload],
    env:{PATH:process.env.PATH,NODE_ENV:'test',PUBLIC_ORIGIN:'http://127.0.0.1',USERS_FILE:join(dir,'users.json'),SITE_ADDONS_FILE:join(dir,'addons.json'),PORT:'0',STREMIO_WEB:'http://127.0.0.1:9',STREMIO_SERVER:'http://127.0.0.1:9'},stdio:['ignore','pipe','pipe','ipc']});
  let stderr='';child.stderr.on('data',b=>{stderr+=b});child.stdout.resume();
  const messages=new Map(),waiters=new Map();
  child.on('message',message=>{messages.set(message.type,true);waiters.get(message.type)?.resolve();});
  const exited=new Promise(resolve=>child.once('exit',(code,gotSignal)=>resolve({code,signal:gotSignal})));
  const waitFor=type=>messages.has(type)?Promise.resolve():new Promise((resolve,reject)=>{
    waiters.set(type,{resolve,reject});exited.then(result=>reject(new Error(`CLI exited before ${type}: ${JSON.stringify(result)} ${stderr}`)));
  });
  try{
    await waitFor('write-entered');child.kill(signal);
    await waitFor('signal-observed');assert.equal(child.exitCode,null,'must remain alive behind the controlled write barrier');
    child.send('release');const result=await exited;
    assert.deepEqual(result,{code:0,signal:null},stderr);
    const saved=JSON.parse(await readFile(join(dir,'feedback/index.json'),'utf8'));assert.deepEqual(saved.users.inbox.reports,{});
  }finally{if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL');await exited;await rm(dir,{recursive:true,force:true});}
});


for (const forceDeadline of [false, true]) test(`CLI seals both reader admissions and ${forceDeadline ? 'retains a finite forced-exit deadline' : 'drains both retained reader jobs before exit'}`, { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gateway-reader-lifecycle-'));
  const preload = join(dir, 'readers.mjs'), serverURL = new URL('./server.mjs', import.meta.url);
  await writeFile(join(dir, 'addons.json'), '[]');
  await writeFile(preload, `import { registerHooks } from 'node:module';
import { Server } from 'node:http';
const nativeListen = Server.prototype.listen;
Server.prototype.listen = function(port, host, callback) {
 if (port !== 0 || host !== '127.0.0.1') throw Error('Unexpected listener');
 return nativeListen.call(this, port, '127.0.0.1', () => { callback(); process.send({type:'ready'}); });
};
const nativeTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
 if (String(callback).includes('process.exit(1)')) {
  process.send({type:'deadline',ms});
  if (${forceDeadline}) return nativeTimeout(callback, 80, ...args);
 }
 return nativeTimeout(callback, ms, ...args);
};
const releases = new Map();
globalThis.lifecycleReaders = ['en', 'ar'].map(language => {
 let closed = false;
 const gate = new Promise(resolve => releases.set(language, resolve));
 return {
  source: 'mangadex-' + language, progressScope: 'fixture:' + language,
  async book() { throw Error('No content requests expected'); },
  close() { closed = true; process.send({type:'closed-' + language}); },
  async settle() {
   if (!closed) throw Error('Reader admission was not sealed before drain');
   process.send({type:'settling-' + language});
   await gate;
   process.send({type:'settled-' + language});
  }
 };
});
process.on('message', value => releases.get(value)?.());
registerHooks({ load(url, context, nextLoad) {
 const result = nextLoad(url, context);
 if (url !== ${JSON.stringify(serverURL.href)}) return result;
 const source = String(result.source);
 const target = 'const { server, settle } = createGateway();';
 if (!source.includes(target)) throw Error('CLI fixture injection target changed');
 return {...result, source:source.replace(target, 'const { server, settle } = createGateway({ mangadexReaders: globalThis.lifecycleReaders });')};
}});
`);
  const child = fork(fileURLToPath(serverURL), [], { execPath: process.execPath, execArgv: ['--max-old-space-size=256', '--import', preload],
    env: { PATH: process.env.PATH, NODE_ENV: 'test', PUBLIC_ORIGIN: 'http://127.0.0.1', USERS_FILE: join(dir, 'users.json'), SITE_ADDONS_FILE: join(dir, 'addons.json'), PORT: '0', STREMIO_WEB: 'http://127.0.0.1:9', STREMIO_SERVER: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; }); child.stdout.resume();
  const messages = new Map(), waiters = new Map();
  child.on('message', value => { messages.set(value.type, value); waiters.get(value.type)?.(value); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  const waitFor = type => messages.has(type) ? Promise.resolve(messages.get(type)) : new Promise((resolve, reject) => {
    waiters.set(type, resolve); exited.then(result => reject(Error(`Exited before ${type}: ${JSON.stringify(result)} ${stderr}`)));
  });
  try {
    await waitFor('ready'); child.kill('SIGTERM');
    const deadline = await waitFor('deadline');
    assert.equal(deadline.ms, 180000);
    assert.ok(deadline.ms >= 8 * (8000 + 8000) + (8000 + 8000) + 30000);
    await Promise.all([waitFor('closed-en'), waitFor('closed-ar'), waitFor('settling-en'), waitFor('settling-ar')]);
    if (!forceDeadline) {
      child.send('en'); await waitFor('settled-en');
      assert.equal(child.exitCode, null, 'Second retained reader job must keep shutdown pending');
      assert.equal(messages.has('settled-ar'), false);
      child.send('ar'); await waitFor('settled-ar');
    }
    assert.deepEqual(await exited, { code: forceDeadline ? 1 : 0, signal: null }, stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited; await rm(dir, { recursive: true, force: true });
  }
});
