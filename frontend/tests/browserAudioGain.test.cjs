const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowserAudioGain, canCaptureAudio } = require('../src/routes/Player/browserAudioGain');
const flush = async () => { for (let i=0;i<8;i++) await Promise.resolve(); };
function fixture(options={}) {
    let clock=0, next=0, owner=true;
    const timers=new Map(), states=[], contexts=[], streams=[], writes=[];
    class Track extends EventTarget { constructor(){super();this.readyState='live';this.muted=!!options.trackMuted;this.stops=0;} stop(){this.readyState='ended';this.stops++;} }
    class Stream extends EventTarget { constructor(){super();this.tracks=options.noTracks?[]:[new Track()];streams.push(this);} getAudioTracks(){return this.tracks;} getTracks(){return this.tracks;} }
    const element=new EventTarget(); let volume=1,muted=false;
    Object.defineProperties(element,{volume:{get:()=>volume,set:v=>{writes.push(['volume',v]);volume=v;element.dispatchEvent(new Event('volumechange'));}},muted:{get:()=>muted,set:v=>{writes.push(['muted',v]);muted=v;element.dispatchEvent(new Event('volumechange'));}}});
    Object.assign(element,{paused:false,ended:false,readyState:4,captureStream:()=>{if(options.captureThrows)throw Error('SecurityError');return new Stream();}});
    const node=()=>({outputs:[],disconnects:0,connect(other){this.outputs.push(other);},disconnect(){this.disconnects++;this.outputs=[];}});
    class Context extends EventTarget {
        constructor(){super();this.state='suspended';this.destination={};this.closed=0;contexts.push(this);}
        resume(){if(options.pendingResume)return new Promise(resolve=>{this.finishResume=()=>{this.state='running';resolve();};});this.state=options.suspended?'suspended':'running';return Promise.resolve();}
        createMediaStreamSource(){return this.source=node();}
        createAnalyser(){return this.analyser={...node(),getFloatTimeDomainData(data){data.fill(options.silent || (options.captureFollowsMute && muted) ? 0 : .05);}};}
        createGain(){return this.gain={...node(),gain:{value:1}};}
        close(){this.closed++;this.state='closed';return Promise.resolve();}
    }
    const model=createBrowserAudioGain({element,AudioContext:Context,onState:v=>states.push(v),isCurrent:()=>owner,now:()=>clock,schedule(fn,delay){const id=++next;timers.set(id,{fn,at:clock+delay});return id;},cancel(id){timers.delete(id);}});
    const tick=async duration=>{const until=clock+duration;for(;;){const entry=[...timers].sort((a,b)=>a[1].at-b[1].at).find(([,v])=>v.at<=until);if(!entry)break;clock=entry[1].at;timers.delete(entry[0]);entry[1].fn();await flush();}clock=until;await flush();};
    return {model,element,states,contexts,streams,writes,timers,tick,async enable(){const result=model.enable();await flush();await tick(120);return result;},setOwner(v){owner=v;}};
}
test('boost opts into one captured path only after preflight and returns ordinary output on reset',async()=>{
    const f=fixture();assert.equal(f.contexts.length,0);assert.equal(f.model.setPercent(150),false);
    assert.equal(await f.enable(),true);const graph=f.contexts[0];assert.equal(graph.gain.gain.value,1);assert.equal(f.element.muted,true);assert.equal(f.states.at(-1).muted,false);
    f.model.setPercent(150);assert.equal(graph.gain.gain.value,1.5);f.model.setPercent(999);assert.equal(graph.gain.gain.value,2);assert.equal(f.states.at(-1).percent,200);
    assert.equal(f.model.setPercent(NaN),false);f.model.setPercent(100);assert.equal(graph.gain.gain.value,1);
    f.model.reset();assert.equal(f.element.muted,false);assert.equal(graph.gain.gain.value,0);assert.equal(graph.closed,1);assert.equal(f.streams[0].tracks[0].stops,1);assert.equal(graph.source.outputs.length,0);assert.equal(f.states.at(-1).phase,'idle');f.model.destroy();assert.equal(f.timers.size,0);
});
test('CORS rejection, muted/missing tracks and silent or suspended capture cannot enable boost or mute ordinary playback',async()=>{
    for(const options of [{captureThrows:true},{trackMuted:true},{noTracks:true},{silent:true},{suspended:true}]){
        const f=fixture(options), result=f.model.enable();await flush();await f.tick(1600);assert.equal(await result,false);assert.equal(f.states.at(-1).phase,'unavailable');assert.deepEqual(f.writes,[]);
        assert.ok(f.contexts.every(c=>c.state==='closed'));assert.ok(f.streams.every(s=>s.tracks.every(t=>t.stops===1)));f.model.destroy();assert.equal(f.timers.size,0);
    }
});
test('virtual mute, pause and volume use the sole captured path; reset restores intended mute and base volume',async()=>{
    const f=fixture();await f.enable();const gain=f.contexts[0].gain.gain;f.model.setPercent(180);assert.equal(gain.value,1.8);
    f.model.setMuted(true);assert.equal(gain.value,0);assert.equal(f.element.muted,true);assert.equal(f.states.at(-1).muted,true);
    f.model.setMuted(false);assert.equal(gain.value,1.8);assert.equal(f.element.muted,true);assert.equal(f.states.at(-1).muted,false);
    f.element.paused=true;f.element.dispatchEvent(new Event('pause'));assert.equal(gain.value,0);f.element.paused=false;f.element.dispatchEvent(new Event('play'));assert.equal(gain.value,1.8);
    f.model.setVolume(40);assert.equal(gain.value,.4);assert.equal(f.states.at(-1).percent,100);assert.equal(f.states.at(-1).volume,40);assert.equal(f.element.muted,true);
    f.model.setVolume(0);assert.equal(gain.value,0);f.model.setVolume(50);assert.equal(gain.value,.5);
    f.model.setVolume(175);assert.equal(gain.value,1.75);assert.equal(f.element.volume,1);assert.equal(f.element.muted,true);
    f.model.setVolume(40);f.model.setMuted(true);f.model.reset();assert.equal(f.element.volume,.4);assert.equal(f.element.muted,true);assert.equal(gain.value,0);f.model.destroy();
});
test('capture that becomes silent on native mute is rejected and original audio is restored',async()=>{
    const f=fixture({captureFollowsMute:true}), enabled=f.model.enable();await flush();assert.equal(f.element.muted,true);
    await f.tick(650);assert.equal(await enabled,false);assert.equal(f.element.muted,false);assert.equal(f.contexts[0].gain.gain.value,0);assert.equal(f.states.at(-1).reason,'silent');f.model.destroy();
});
test('source changes and capture/context failures stop tracks and disconnect every owned node',async()=>{
    for(const event of ['loadstart','emptied','error','track-muted','track-ended','removed','context-suspended']){
        const f=fixture();await f.enable();f.model.setPercent(200);const graph=f.contexts[0],stream=f.streams[0];
        if(event==='track-muted'){stream.tracks[0].muted=true;stream.tracks[0].dispatchEvent(new Event('mute'));}else if(event==='track-ended'){stream.tracks[0].readyState='ended';stream.tracks[0].dispatchEvent(new Event('ended'));}else if(event==='removed'){stream.getAudioTracks=()=>[];stream.dispatchEvent(new Event('removetrack'));}else if(event==='context-suspended'){graph.state='suspended';graph.dispatchEvent(new Event('statechange'));}else f.element.dispatchEvent(new Event(event));
        assert.equal(f.element.muted,false,event);assert.equal(graph.gain.gain.value,0,event);assert.equal(graph.closed,1,event);assert.equal(graph.source.disconnects,1);assert.equal(graph.analyser.disconnects,1);assert.equal(graph.gain.disconnects,1);assert.equal(stream.tracks[0].stops,1);assert.equal(f.model.setPercent(200),false);f.model.destroy();
    }
});
test('an obsolete async resume cannot enable a new graph or erase its cancellation handler',async()=>{
    const f=fixture({pendingResume:true});const old=f.model.enable();await flush();f.model.reset();assert.equal(await old,false);
    const next=f.model.enable();await flush();f.contexts[0].finishResume();await flush();f.model.destroy();assert.equal(await next,false);
    assert.ok(f.contexts.every(c=>c.closed===1));assert.equal(f.timers.size,0);assert.deepEqual(f.writes,[]);
});
test('lost ownership and disposal block stale operations without publishing into another source',async()=>{
    const f=fixture();await f.enable();f.setOwner(false);const before=f.states.length;assert.equal(f.model.setPercent(200),false);assert.equal(await f.enable(),false);f.model.destroy();assert.equal(f.states.length,before);assert.equal(f.contexts[0].closed,1);assert.equal(canCaptureAudio({},function(){}),false);assert.equal(canCaptureAudio(f.element,null),false);
});

test('queued initial capture events do not invalidate the same live audio track',async()=>{
    const f=fixture();await f.enable();f.streams[0].dispatchEvent(new Event('addtrack'));f.streams[0].tracks[0].dispatchEvent(new Event('mute'));
    assert.equal(f.states.at(-1).phase,'ready');assert.equal(f.model.setPercent(150),true);f.model.destroy();
});
test('a newly captured muted track gets a bounded chance to become live before validation',async()=>{
    const f=fixture({trackMuted:true});const enabled=f.model.enable();await flush();await f.tick(100);f.streams[0].tracks[0].muted=false;await f.tick(160);assert.equal(await enabled,true);f.model.destroy();assert.equal(f.timers.size,0);
});
