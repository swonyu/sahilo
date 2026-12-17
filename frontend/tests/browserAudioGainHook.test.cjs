const test = require('node:test');
const assert = require('node:assert/strict');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');
function harness() {
    const slots=[], models=[];let cursor=0,effects=[];
    const React={
        useRef(value){const index=cursor++;return slots[index]??={current:value};},
        useState(initial){const index=cursor++;if(!(index in slots))slots[index]={value:initial};return[slots[index].value,value=>{slots[index].value=value;}];},
        useCallback(fn){cursor++;return fn;},
        useLayoutEffect(fn,deps){const index=cursor++,before=slots[index];if(!deps||!before||deps.some((v,i)=>v!==before.deps?.[i]))effects.push(()=>{before?.cleanup?.();slots[index]={deps,cleanup:fn()};});},
    };
    const useGain=loadActualModule('routes/Player/useBrowserAudioGain.js',{react:React,'./browserAudioGain':{
        canCaptureAudio:element=>!!element?.captureStream,
        createBrowserAudioGain(options){let active=false, volume=50, muted=false;const publish=()=>options.onState({phase:active?'ready':'idle',active,percent:Math.max(100,volume),volume,muted});const model={options,destroyed:0,requested:[],
            enable(){active=true;publish();return Promise.resolve(true);},
            setVolume(value){if(!active)return false;volume=Math.min(200,Math.max(0,value));muted=false;model.requested.push(value);publish();return true;},
            setMuted(value){if(!active)return false;muted=value;publish();return true;},
            reset(){active=false;publish();},destroy(){model.destroyed++;}};models.push(model);return model;},
    }},{window:{AudioContext:function(){}}});
    return {models,render(props){cursor=0;effects=[];const result=useGain(props);effects.forEach(fn=>fn());return result;},close(){slots.forEach(s=>s?.cleanup?.());}};
}
test('actual hook opts in, displays boosted volume, preserves normal controls and destroys graphs at source/account boundaries',async()=>{
    const h=harness(),values=[],mutes=[];const element={captureStream(){}},containerRef={current:{querySelector:()=>element}};
    const props={enabled:true,owner:'account-a',selection:{id:'A'},stream:{url:'a'},manifest:{},containerRef,volume:50,muted:false,setVolume:v=>values.push(v),setMuted:v=>mutes.push(v)};
    h.render(props);let view=h.render(props);assert.equal(h.models.length,1);assert.equal(view.volume,50);assert.equal(view.controls.phase,'idle');
    await view.controls.enable();view=h.render(props);assert.equal(view.controls.phase,'ready');view.changeVolume(175);assert.deepEqual(values,[],'active capture must not call upstream volume setter, which unmutes native output');
    view=h.render({...props,volume:100});assert.equal(view.volume,175);assert.deepEqual(h.models[0].requested,[175]);
    view.changeVolume(65);assert.deepEqual(values,[]);assert.equal(h.models[0].requested.at(-1),65);
    view=h.render({...props,volume:65,muted:true});assert.equal(view.volume,65);assert.equal(view.muted,false,'native mute is internal while captured output is active');
    view.changeMuted(true);view=h.render({...props,volume:65,muted:true});assert.equal(view.muted,true);assert.deepEqual(mutes,[]);
    view.changeMuted(false);view=h.render({...props,volume:65,muted:true});assert.equal(view.muted,false);
    view.controls.reset();view=h.render({...props,volume:65});assert.equal(view.volume,65);assert.equal(view.controls.phase,'idle');
    const replacement={...props,owner:'account-b',selection:{id:'B'},stream:{url:'b'}};h.render(replacement);view=h.render(replacement);
    assert.equal(h.models[0].destroyed,1);assert.equal(h.models[0].options.isCurrent(),false);assert.equal(h.models[1].options.isCurrent(),true);
    h.models[0].options.onState({phase:'ready',percent:200});view=h.render(replacement);assert.equal(view.controls.phase,'idle');
    h.render({...replacement,enabled:false});view=h.render({...replacement,enabled:false});assert.equal(view.controls,null);assert.equal(h.models[1].destroyed,1);
    view.changeMuted(true);assert.deepEqual(mutes,[true]);view.changeVolume(130);assert.equal(values.at(-1),130,'native shell/cast caller retains existing volume semantics');h.close();
});
test('unsupported browser/absent media exposes no boost controls and creates no graph',()=>{
    const h=harness(),values=[];const props={enabled:true,containerRef:{current:{querySelector:()=>null}},volume:40,setVolume:v=>values.push(v)};
    h.render(props);const view=h.render(props);assert.equal(view.controls,null);assert.equal(h.models.length,0);view.changeVolume(70);assert.deepEqual(values,[70]);h.close();
});
