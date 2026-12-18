// Actual installed core response/selection contract and actual useStatistics hook.
// All fetches are answered in memory; no browser, server, account store or engine.
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { createSettingsCore } = require('./helpers/settingsCoreHarness.cjs');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');
let playerA, playerB, server, payloadA, payloadB;
const infoHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
async function captureCore() {
    const core = await createSettingsCore({ workerFile: path.join(__dirname, 'helpers/playerStatisticsCoreWorker.cjs') });
    const args = fileIdx => ({
        stream: { infoHash, fileIdx, title: 'Owned episode ' + fileIdx },
        streamRequest: { base: 'https://continuity-fixture.invalid/manifest.json', path: { resource: 'stream', type: 'series', id: 'qa-continuity:1:' + (fileIdx + 1), extra: [] } },
        metaRequest: { base: 'https://continuity-fixture.invalid/manifest.json', path: { resource: 'meta', type: 'series', id: 'qa-continuity', extra: [] } },
        subtitlesPath: { resource: 'subtitles', type: 'series', id: 'qa-continuity:1:' + (fileIdx + 1), extra: [] },
    });
    const ready = async fileIdx => {
        const end = Date.now() + 3000;
        while (Date.now() < end) {
            const value = await core.transport.getState('streaming_server');
            if (value.statistics?.type === 'Ready' && value.statistics.content.streamName === ['Owned episode A.mp4', 'Owned episode B.mp4'][fileIdx]) return value;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw Error('Owned statistics did not become Ready');
    };
    try {
        await core.transport.dispatch({ action: 'Load', args: { model: 'Player', args: args(0) } }, 'player');
        await core.transport.dispatch({ action: 'StreamingServer', args: { action: 'GetStatistics', args: { infoHash, fileIdx: 0 } } });
        server = await ready(0);
        playerA = await core.transport.getState('player');
        payloadA = server.statistics.content;
        await core.transport.dispatch({ action: 'Load', args: { model: 'Player', args: args(1) } }, 'player');
        playerB = await core.transport.getState('player');
        const beforeRequest = await core.transport.getState('streaming_server');
        assert.equal(playerB.selected.stream.fileIdx, 1);
        assert.equal(playerB.stream.content.fileIdx, 1);
        assert.equal(beforeRequest.selected.statistics.fileIdx, 0);
        assert.equal(beforeRequest.statistics.content.streamProgress, 0.85);
        await core.transport.dispatch({ action: 'StreamingServer', args: { action: 'GetStatistics', args: { infoHash, fileIdx: 1 } } });
        const pending = await core.transport.getState('streaming_server');
        assert.equal(pending.selected.statistics.fileIdx, 1);
        assert.equal(pending.statistics.type, 'Ready');
        assert.equal(pending.statistics.content.streamProgress, 0.85);
        payloadB = (await ready(1)).statistics.content;
        assert.equal(payloadB.streamProgress, 0.2);
    } finally {
        await core.close();
    }
}
const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
function host(){
 let slots=[],cursor=0,layout=[],passive=[],activity=true,sequence=0,writes=0;
 const calls=[],timeouts=new Map(),intervals=new Map(),coreActions=[];
 const same=(a,b)=>a&&b&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));
 function effect(kind,fn,deps){const i=cursor++,prior=slots[i];if(prior&&same(prior.deps,deps))return;const slot=slots[i]={kind,deps,cleanup:prior?.cleanup};(kind==='layout'?layout:passive).push(()=>{prior?.cleanup?.();slot.cleanup=fn();});}
 const react={
  useMemo(fn,deps){const i=cursor++;if(!slots[i]||!same(slots[i].deps,deps))slots[i]={deps,value:fn()};return slots[i].value;},
  useRef(initial){const i=cursor++;return slots[i]??={current:initial};},
  useState(initial){const i=cursor++;const slot=slots[i]??={value:typeof initial==='function'?initial():initial};return[slot.value,value=>{writes++;slot.value=typeof value==='function'?value(slot.value):value;}];},
  useEffect:(fn,deps)=>effect('passive',fn,deps),useLayoutEffect:(fn,deps)=>effect('layout',fn,deps),
 };
 const core = { transport: { dispatch: action => coreActions.push(action) } };
 const hook = loadActualModule('routes/Player/useStatistics.ts', {
  react,
  'stremio/common/useRouteFocused': { useRouteActive: () => activity },
  'stremio/core': { useCore: () => core },
 }, {
  URL, AbortController,
  fetch(url,options){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});calls.push({url,options,resolve,reject});return promise;},
  window:{setTimeout(fn,ms){assert.equal(ms,4500);const id=++sequence;timeouts.set(id,fn);return id;},clearTimeout:id=>timeouts.delete(id),
   setInterval(fn,ms){assert.equal(ms,5000);const id=++sequence;intervals.set(id,fn);return id;},clearInterval:id=>intervals.delete(id)},
 }).default;
 return {calls,coreActions,
  render(player=playerA,streaming=server,{commit=true,active=true}={}){const previous=slots.slice();cursor=0;layout=[];passive=[];activity=active;const value=hook(player,streaming);if(commit){layout.forEach(fn=>fn());passive.forEach(fn=>fn());}else slots=previous;return JSON.parse(JSON.stringify(value));},
  async answer(call,payload=payloadA,{ok=true}={}){call.resolve({ok,json:async()=>payload});await flush();},
  async startBody(call){let resolve;call.resolve({ok:true,json:()=>new Promise(r=>{resolve=r;})});await flush();return async payload=>{resolve(payload);await flush();};},
  async reject(call){call.reject(Error('Owned request failure'));await flush();},
  async poll(){for(const fn of Array.from(intervals.values()))fn();await flush();},
  async timeout(){for(const [id,fn]of Array.from(timeouts)){timeouts.delete(id);fn();}await flush();},
  async close(){for(const slot of slots)slot?.cleanup?.();slots=[];await flush();assert.equal(intervals.size,0);assert.equal(timeouts.size,0);},
  get writes(){return writes;},get timers(){return{intervals:intervals.size,timeouts:timeouts.size};},
 };
}
let parentTest;
async function check(name, run) {
 await parentTest.test(name, async () => {
  const h=host();
  try { await run(h); } finally { await h.close(); }
 });
}
test('torrent statistics belong to the exact active request', async t => {
 parentTest=t;
 await captureCore();
 await check('exact A statistics use actual core Ready payload',async h=>{h.render();assert.equal(h.calls.length,1);await h.answer(h.calls[0]);const out=h.render();assert.equal(out.completed,85);assert.equal(out.peers,8);assert.equal(out.speed,1);assert.equal(out.error,false);});
 await check('actual same-hash B transition does not display retained Ready A',async h=>{h.render();await h.answer(h.calls[0]);h.render();const out=h.render(playerB);assert.equal(out.completed,null);assert.equal(out.progress,0);assert.equal(out.peers,8);assert.equal(out.speed,1);await h.answer(h.calls[1],payloadB);assert.equal(h.render(playerB).completed,20);assert.equal(h.coreActions.length,0,'no duplicate core polling');});
 await check('pending B cannot make old A content current',async h=>{h.render();await h.answer(h.calls[0]);h.render(playerB);const pendingServer={...server,selected:{...server.selected,statistics:{infoHash:payloadA.infoHash,fileIdx:1}}};assert.equal(h.render(playerB,pendingServer).completed,null);assert.equal(h.calls.length,2);await h.answer(h.calls[1],payloadB);assert.equal(h.render(playerB,pendingServer).completed,20);});
 await check('A to B to A rejects both old callbacks, including equal legitimate new A data',async h=>{h.render();const first=h.calls[0];h.render(playerB);const middle=h.calls[1];h.render(playerA);const last=h.calls[2];assert.equal(first.options.signal.aborted,true);assert.equal(middle.options.signal.aborted,true);await h.answer(first,payloadA);assert.equal(h.render(playerA).completed,null);await h.answer(middle,payloadB);assert.equal(h.render(playerA).completed,null);await h.answer(last,payloadA);assert.equal(h.render(playerA).completed,85);});
 await check('same-file new selected owner invalidates an old body response',async h=>{h.render();const finish=await h.startBody(h.calls[0]);const fresh={...playerA,selected:{...playerA.selected}};h.render(fresh);await finish(payloadA);assert.equal(h.render(fresh).completed,null);await h.answer(h.calls[1],payloadA);assert.equal(h.render(fresh).completed,85);});
 await check('equal successful responses remain valid and ordinary renders do not restart polling',async h=>{h.render();await h.answer(h.calls[0]);for(let i=0;i<4;i++)assert.equal(h.render({...playerA,title:'Unrelated '+i}).completed,85);assert.equal(h.calls.length,1);await h.poll();await h.answer(h.calls[1],payloadA);assert.equal(h.render().completed,85);assert.equal(h.timers.intervals,1);});
 await check('overlapping interval does not duplicate an in-flight request',async h=>{h.render();await h.poll();await h.poll();assert.equal(h.calls.length,1);await h.answer(h.calls[0]);await h.poll();assert.equal(h.calls.length,2);});
 await check('timeout retries and ignores the old delayed success',async h=>{h.render();const old=h.calls[0];await h.timeout();assert.equal(old.options.signal.aborted,true);assert.equal(h.render().error,true);await h.poll();const retry=h.calls[1];await h.answer(old,payloadB);assert.equal(h.render().completed,null);assert.equal(h.render().error,true);await h.answer(retry,payloadA);assert.equal(h.render().completed,85);assert.equal(h.render().error,false);});
 await check('timeout during body decoding cannot overwrite retry result',async h=>{h.render();const finish=await h.startBody(h.calls[0]);await h.timeout();await h.poll();await h.answer(h.calls[1],payloadA);await finish(payloadB);assert.equal(h.render().completed,85);assert.equal(h.render().error,false);});
 await check('HTTP failure clears file statistics and equal retry success restores them',async h=>{h.render();await h.answer(h.calls[0]);await h.poll();await h.answer(h.calls[1],payloadA,{ok:false});const bad=h.render();assert.equal(bad.completed,null);assert.equal(bad.error,true);await h.poll();await h.answer(h.calls[2],payloadA);assert.equal(h.render().completed,85);assert.equal(h.render().error,false);});
 await check('late old failure cannot replace a current success',async h=>{h.render();const old=h.calls[0];h.render(playerB);await h.answer(h.calls[1],payloadB);await h.reject(old);assert.equal(h.render(playerB).completed,20);assert.equal(h.render(playerB).error,false);});
 await check('route deactivation cancels; reactivation has a fresh generation',async h=>{h.render();const old=h.calls[0];h.render(playerA,server,{active:false});assert.equal(old.options.signal.aborted,true);assert.equal(h.timers.intervals,0);await h.answer(old);h.render();assert.equal(h.calls.length,2);assert.equal(h.render().completed,null);await h.answer(h.calls[1]);assert.equal(h.render().completed,85);});
 await check('selected-null with raw Ready stream cannot poll or expose old file',async h=>{h.render();await h.answer(h.calls[0]);const out=h.render({...playerA,selected:null});assert.equal(out.infoHash,null);assert.equal(out.completed,null);assert.equal(h.timers.intervals,0);assert.equal(h.calls.length,1);});
 await check('abandoned speculative render leaves committed request valid',async h=>{h.render();const first=h.calls[0];h.render(playerB,server,{commit:false});assert.equal(h.calls.length,1);assert.equal(first.options.signal.aborted,false);await h.answer(first);assert.equal(h.render().completed,85);});
 await check('server switch discards old-server metrics and keeps authenticated proxy path/policy',async h=>{h.render();await h.answer(h.calls[0]);const secure={...server,selected:{transportUrl:'https://owned-fixture.invalid/server/'}};const out=h.render(playerA,secure);assert.equal(out.completed,null);assert.equal(out.peers,0);assert.equal(out.speed,0);const c=h.calls[1];assert.equal(c.url,'https://owned-fixture.invalid/server/'+payloadA.infoHash+'/0/stats.json');assert.equal(c.options.credentials,'same-origin');assert.equal(c.options.method,'GET');assert.equal(c.options.mode,'cors');assert.equal(c.options.cache,'default');assert.equal(c.options.redirect,'follow');assert.equal(c.options.headers['Content-Type'],'application/json');await h.answer(c);assert.equal(h.render(playerA,secure).completed,85);});
 await check('null file selector preserves actual core hash-only stats endpoint',async h=>{const p={...playerA,selected:{...playerA.selected},stream:{type:'Ready',content:{...playerA.stream.content,fileIdx:null}}};h.render(p);assert.equal(h.calls[0].url,'http://127.0.0.1:11470/'+payloadA.infoHash+'/stats.json');await h.answer(h.calls[0],{...payloadA,streamLen:null,streamProgress:null});assert.equal(h.render(p).completed,null);assert.equal(h.render(p).error,false);});
 await check('matching uppercase payload hash is accepted',async h=>{h.render();await h.answer(h.calls[0],{...payloadA,infoHash:payloadA.infoHash.toUpperCase()});assert.equal(h.render().completed,85);});
 for(const [name,value]of[['wrong hash',{...payloadA,infoHash:'b'.repeat(40)}],['NaN speed',{...payloadA,downloadSpeed:NaN}],['negative peers',{...payloadA,peers:-1}],['infinite length',{...payloadA,streamLen:Infinity}],['malformed progress',{...payloadA,streamProgress:'85%'}],['missing downloaded',{...payloadA,downloaded:undefined}]]){
  await check('rejects '+name+' without poisoning displayed progress',async h=>{h.render();await h.answer(h.calls[0],value);const out=h.render();assert.equal(out.error,true);assert.equal(out.completed,null);assert.equal(out.progress,0);assert.equal(out.peers,0);assert.equal(out.speed,0);});
 }
 await check('unmount cancels and late response causes no state write',async h=>{h.render();const call=h.calls[0],before=h.writes;await h.close();assert.equal(call.options.signal.aborted,true);await h.answer(call);assert.equal(h.writes,before);});
});
