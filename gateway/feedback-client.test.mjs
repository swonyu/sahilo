import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(process.env.FEEDBACK_CLIENT_SOURCE || new URL('./feedback-assets/feedback.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise,resolve,reject }; };
const picture = (size = 16) => new Blob([new Uint8Array(size)], { type:'image/png' });

// Executes the real client. DOM, media events, decoding, readers and HTTP are
// controllable fixtures; this does not certify a device microphone or codec.
function harness(options = {}) {
  class Element {
    constructor(tag='div') { this.tag=tag; this.children=[]; this.listeners=new Map(); this.value=''; this.textContent=''; this.disabled=false; this.dataset={}; }
    addEventListener(type, fn) { if(!this.listeners.has(type))this.listeners.set(type,[]); this.listeners.get(type).push(fn); }
    fire(type, values={}) { const event={ preventDefault(){this.defaultPrevented=true;},...values }; return Promise.all((this.listeners.get(type)||[]).map(fn=>fn(event))); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children=children; }
    focus() {}
  }
  const ids=Object.fromEntries(['feedback-form','pictures','feedback-text','record','result','recording-status','send','attachments','consent'].map(id=>[id,new Element(id)]));
  ids['feedback-form'].dataset.context='a'.repeat(64); ids['feedback-text'].value=options.text ?? 'Synthetic local feedback'; ids.consent.checked=true;
  const close=new Element('a'), window=new Element('window'), parent=options.standalone?window:{messages:[],postMessage(...args){this.messages.push(args);}};
  window.parent=parent; window.confirm=()=>options.confirm !== false;
  const activeUrls=new Map(), readers=[], recorders=[], streams=[], requests=[], timers=new Map();
  let urlId=0,timerId=0,mediaCalls=0;
  const stream=()=>{const track={stopped:false,stop(){this.stopped=true;}};const item={getTracks:()=>[track],track};streams.push(item);return item;};
  class Image {
    constructor(){this.width=options.width ?? 20;this.height=options.height ?? 20;}
    decode(){return options.decode ? options.decode(this) : Promise.resolve();}
  }
  class FileReader {
    constructor(){readers.push(this);this.aborted=false;}
    readAsDataURL(file){this.file=file;if(options.read !== 'pending')queueMicrotask(()=>options.read==='error'?this.onerror?.({type:'error'}):this.complete());}
    complete(){if(this.aborted)return;this.result=`data:${this.file.type};base64,Zml4dHVyZQ==`;this.onload?.();}
    abort(){this.aborted=true;this.onabort?.();}
  }
  class MediaRecorder extends Element {
    static isTypeSupported(){return options.mime !== false;}
    constructor(value){super('recorder');this.stream=value;this.state='inactive';recorders.push(this);}
    start(){this.state='recording';}
    stop(){this.state='inactive';this.stopPending=true;}
    async finish(){this.stopPending=false;await this.fire('dataavailable',{data:new Blob(['synthetic audio'],{type:'audio/webm'})});await this.fire('stop');}
  }
  const document={querySelector:selector=>ids[selector.slice(1)],querySelectorAll:()=>[close],createElement(tag){
    const e=new Element(tag);
    if(tag==='canvas'){e.getContext=()=>({drawImage(){}});e.toBlob=callback=>options.canvas ? options.canvas(callback) : queueMicrotask(()=>callback(options.canvasNull?null:new Blob(['sanitized'],{type:'image/jpeg'})));}
    return e;
  }};
  if(options.supported!==false)window.MediaRecorder=MediaRecorder;
  const navigator=options.supported===false ? {} : {mediaDevices:{getUserMedia:()=>{mediaCalls++;return options.microphone ? options.microphone() : Promise.resolve(stream());}}};
  vm.runInNewContext(source,{document,window,navigator,Image,MediaRecorder,FileReader,Blob,AbortController,location:{origin:'https://fixture.invalid'},
    URL:{createObjectURL:file=>{const url=`blob:fixture-${++urlId}`;activeUrls.set(url,file);return url;},revokeObjectURL:url=>activeUrls.delete(url)},
    setInterval(fn){timers.set(++timerId,fn);return timerId;},clearInterval:id=>timers.delete(id),Date,
    fetch(url,opts){const pending=deferred();const entry={url,opts,payload:JSON.parse(opts.body),reply(status=201,body={message:'Received',id:'1'.repeat(32)}){pending.resolve({ok:status<400,status,json:async()=>body});},fail:pending.reject};requests.push(entry);opts.signal?.addEventListener('abort',()=>pending.reject(new DOMException('Aborted','AbortError')));return pending.promise;}
  },{filename:'feedback.js'});
  return {ids,close,window,parent,activeUrls,readers,recorders,streams,requests,timers,stream,get mediaCalls(){return mediaCalls;},get createdUrls(){return urlId;},
    choose(files){if(ids.pictures.disabled)return Promise.resolve();ids.pictures.files=files;return ids.pictures.fire('change');},
    clickRecord(){return ids.record.disabled?Promise.resolve():ids.record.fire('click');},
    submit(){return ids['feedback-form'].fire('submit');},
    pagehide(){return window.fire('pagehide');},
    images(){return ids.attachments.children.filter(row=>row.children[0]?.tag==='img').length;},
    voices(){return ids.attachments.children.filter(row=>row.children[0]?.tag==='audio').length;}
  };
}

test('unavailable recording keeps text/pictures available without requesting a microphone',()=>{
  const h=harness({supported:false});assert.equal(h.ids.record.disabled,true);assert.match(h.ids.record.textContent,/unavailable/);assert.equal(h.mediaCalls,0);assert.equal(h.ids.send.disabled,false);
});
test('denied microphone and unsupported recording format release controls and tracks',async()=>{
  const denied=harness({microphone:()=>Promise.reject(Object.assign(Error('denied'),{name:'NotAllowedError'}))});await denied.clickRecord();assert.match(denied.ids.result.textContent,/not allowed/);assert.equal(denied.ids.send.disabled,false);assert.equal(denied.requests.length,0);
  const unsupported=harness({mime:false});await unsupported.clickRecord();assert.equal(unsupported.streams[0].track.stopped,true);assert.match(unsupported.ids.result.textContent,/compatible voice format/);assert.equal(unsupported.ids.send.disabled,false);
});
test('corrupt, oversize and unencodable pictures leave no preview or object URL',async()=>{
  for(const options of [{decode:()=>Promise.reject(Error('corrupt picture'))},{canvasNull:true}]){
    const h=harness(options);await h.choose([picture()]);assert.equal(h.images(),0);assert.equal(h.activeUrls.size,0);assert.notEqual(h.ids.result.textContent,'');assert.equal(h.ids.send.disabled,false);
  }
  const h=harness({decode:()=>{throw Error('must not decode oversize image');}});await h.choose([picture(2*1024*1024+1)]);assert.match(h.ids.result.textContent,/2 MB/);assert.equal(h.activeUrls.size,0);
});
test('pending picture decoding cannot silently send a text-only report',async()=>{
  const decode=deferred(),h=harness({decode:()=>decode.promise});const change=h.choose([picture()]);await flush();const submit=h.submit();await flush();const posted=h.requests.length;
  for(const request of h.requests)request.reply();decode.resolve();await change;await submit;await h.pagehide();assert.equal(posted,0,'Send must wait for the chosen picture');
});
test('overlapping picture selections cannot exceed the two-image limit',async()=>{
  const decode=deferred(),h=harness({decode:()=>decode.promise});const first=h.choose([picture(),picture()]);const second=h.choose([picture(),picture()]);decode.resolve();await Promise.all([first,second]);const count=h.images();await h.pagehide();assert.equal(count,2);
});
test('Cancel releases a deferred decode and never starts the second chosen picture',async()=>{
  const decode=deferred();let decodes=0;const h=harness({decode:()=>{decodes++;return decode.promise;}});const change=h.choose([picture(),picture()]);await flush();await h.close.fire('click');const remaining=h.activeUrls.size;decode.resolve();await change;
  assert.equal(remaining,0);assert.equal(h.activeUrls.size,0);assert.equal(decodes,1);assert.equal(h.createdUrls,1);assert.equal(h.images(),0);assert.equal(h.requests.length,0);
});
test('Cancel during canvas encoding prevents late completion from starting another decode or URL',async()=>{
  let finish,decodes=0;const h=harness({decode:()=>{decodes++;return Promise.resolve();},canvas:callback=>{finish=callback;}});const change=h.choose([picture(),picture()]);await flush();await h.close.fire('click');const remaining=h.activeUrls.size;finish(picture());await flush();
  const lateDecodes=decodes,lateUrls=h.activeUrls.size,created=h.createdUrls;
  // Drain the old client's unwanted second canvas callback so the baseline terminates.
  finish(picture());await change;
  assert.equal(remaining,0);assert.deepEqual({decodes:lateDecodes,activeUrls:lateUrls,createdUrls:created},{decodes:1,activeUrls:0,createdUrls:1});assert.equal(h.images(),0);assert.equal(h.requests.length,0);
});
for(const stage of ['decode','canvas'])test(`recording Stop stays usable during deferred picture ${stage}`,async()=>{
  const pending=deferred();let finish;
  const h=harness(stage==='decode'?{decode:()=>pending.promise}:{canvas:callback=>{finish=callback;}});
  await h.clickRecord();const change=h.choose([picture()]);await flush();const stopDisabled=h.ids.record.disabled;await h.clickRecord();const state=h.recorders[0].state;
  if(stage==='decode')pending.resolve();else finish(picture());await change;
  if(h.recorders[0].state==='recording')await h.clickRecord();
  await h.recorders[0].finish();const images=h.images(),voices=h.voices();const submit=h.submit();await flush();const kinds=h.requests[0]?.payload.files.map(file=>file.kind);for(const request of h.requests)request.reply();await submit;await h.pagehide();
  assert.equal(stopDisabled,false,'image processing must not disable Stop');assert.equal(state,'inactive','Stop must reach the recorder while image work is pending');assert.equal(images,1);assert.equal(voices,1);assert.deepEqual(Array.from(kinds),['image','voice']);assert.equal(h.streams[0].track.stopped,true);assert.equal(h.activeUrls.size,0);
});
test('closing during a microphone request stops a late stream without creating a recorder',async()=>{
  const permission=deferred(),h=harness({microphone:()=>permission.promise});const start=h.clickRecord();await h.close.fire('click');const value=h.stream();permission.resolve(value);await start;
  assert.equal(value.track.stopped,true);assert.equal(h.recorders.length,0);assert.equal(h.requests.length,0);
});
test('Stop-to-Send waits for final dataavailable/stop before sending the voice note',async()=>{
  const h=harness();await h.clickRecord();await h.clickRecord();const earlySubmit=h.submit();await flush();const early=h.requests.length;await h.recorders[0].finish();for(const request of h.requests)request.reply();await earlySubmit;
  assert.equal(early,0,'inactive recorder state alone does not mean the voice blob is ready');assert.equal(h.voices(),1);assert.equal(h.streams[0].track.stopped,true);
  const submit=h.submit();await flush();assert.equal(h.requests.length,1);assert.equal(h.requests[0].payload.files[0].kind,'voice');h.requests[0].reply();await submit;await h.pagehide();
});
test('Stop cannot start a replacement recorder before the prior stop event finishes',async()=>{
  const h=harness();await h.clickRecord();await h.clickRecord();await h.clickRecord();const count=h.recorders.length;for(const recorder of h.recorders)await recorder.finish();await h.pagehide();assert.equal(count,1);assert.ok(h.streams.every(value=>value.track.stopped));
});
test('empty recording reports failure, retains the draft and permits another recording',async()=>{
  const h=harness();await h.choose([picture()]);await h.clickRecord();await h.clickRecord();
  await h.recorders[0].fire('dataavailable',{data:new Blob([],{type:'audio/webm'})});await h.recorders[0].fire('stop');
  assert.equal(h.voices(),0);assert.equal(h.images(),1);assert.equal(h.ids['feedback-text'].value,'Synthetic local feedback');
  assert.match(h.ids.result.textContent,/No audio was captured/);assert.doesNotMatch(h.ids['recording-status'].textContent,/Listen/);
  assert.equal(h.ids.send.disabled,false);assert.equal(h.ids.record.disabled,false);assert.equal(h.streams[0].track.stopped,true);assert.equal(h.timers.size,0);assert.equal(h.requests.length,0);
  await h.clickRecord();assert.equal(h.ids.result.textContent,'');await h.clickRecord();await h.recorders[1].finish();
  assert.equal(h.voices(),1);assert.equal(h.images(),1);assert.ok(h.streams.every(value=>value.track.stopped));await h.pagehide();assert.equal(h.activeUrls.size,0);
});
test('pagehide during attachment encoding aborts the reader and never starts POST',async()=>{
  const h=harness({read:'pending'});await h.choose([picture()]);const submit=h.submit();await flush();await h.pagehide();for(const reader of h.readers)reader.complete();await flush();for(const request of h.requests)request.reply();await submit;
  assert.equal(h.requests.length,0);assert.ok(h.readers.every(reader=>reader.aborted));assert.equal(h.activeUrls.size,0);
});
test('pagehide aborts an in-flight POST instead of leaving a background request',async()=>{
  const h=harness();const submit=h.submit();await flush();await h.pagehide();const aborted=h.requests[0].opts.signal?.aborted===true;h.requests[0].reply();await submit;assert.equal(aborted,true);
});
test('send failure preserves draft, sanitized picture and consent; unavailable recording remains disabled',async()=>{
  const h=harness({supported:false});await h.choose([picture()]);const submit=h.submit();await flush();h.requests[0].reply(503,{error:'Synthetic send failure'});await submit;
  assert.equal(h.ids['feedback-text'].value,'Synthetic local feedback');assert.equal(h.images(),1);assert.equal(h.ids.consent.checked,true);assert.match(h.ids.result.textContent,/send failure/);assert.equal(h.ids.send.disabled,false);assert.equal(h.ids.record.disabled,true);await h.pagehide();
});
test('attachment read failure is reported as a local read error and makes no POST',async()=>{
  const h=harness({read:'error'});await h.choose([picture()]);await h.submit();assert.equal(h.requests.length,0);assert.match(h.ids.result.textContent,/attachment.*read/i);assert.equal(h.images(),1);await h.pagehide();
});
test('account-context conflict retains the original context and unsent private draft',async()=>{
  const h=harness();await h.choose([picture()]);const submit=h.submit();await flush();const request=h.requests[0];assert.equal(request.opts.credentials,'same-origin');assert.equal(request.opts.headers['X-Streamio-Feedback-Context'],'a'.repeat(64));request.reply(409,{error:'Account changed. Reload this form.'});await submit;
  assert.equal(h.images(),1);assert.equal(h.ids['feedback-text'].value,'Synthetic local feedback');assert.match(h.ids.result.textContent,/Account changed/);await h.pagehide();
});
test('foreign close messages and refused discard cannot silently clear an active draft',async()=>{
  const h=harness({confirm:false});await h.choose([picture()]);await h.window.fire('message',{origin:'https://other.invalid',source:h.parent,data:{type:'streamio:feedback-request-close'}});await h.close.fire('click');assert.equal(h.images(),1);assert.equal(h.activeUrls.size,1);await h.pagehide();assert.equal(h.activeUrls.size,0);
});
test('Cancel stops active microphone tracks immediately, before late recorder events',async()=>{
  const h=harness();await h.clickRecord();await h.close.fire('click');const stopped=h.streams[0].track.stopped;await h.recorders[0].finish();assert.equal(stopped,true);assert.equal(h.voices(),0);assert.equal(h.timers.size,0);assert.equal(h.activeUrls.size,0);
});
test('inactive recording error releases tracks and restores text/picture Send without a stop event',async()=>{
  const h=harness();await h.clickRecord();h.recorders[0].state='inactive';await h.recorders[0].fire('error');assert.equal(h.streams[0].track.stopped,true);assert.equal(h.ids.send.disabled,false);assert.match(h.ids.result.textContent,/Recording failed/);assert.equal(h.voices(),0);await h.pagehide();
});
test('Cancel during local attachment encoding aborts safely before any POST',async()=>{
  const h=harness({read:'pending'});await h.choose([picture()]);const submit=h.submit();await flush();await h.close.fire('click');for(const reader of h.readers)reader.complete();await flush();for(const request of h.requests)request.reply();await submit;const posts=h.requests.length;await h.pagehide();assert.equal(posts,0);assert.ok(h.readers.every(reader=>reader.aborted));
});
test('malformed success JSON cannot erase the unconfirmed draft or selected picture',async()=>{
  const h=harness();await h.choose([picture()]);const submit=h.submit();await flush();h.requests[0].reply(201,{});await submit;assert.equal(h.ids['feedback-text'].value,'Synthetic local feedback');assert.equal(h.images(),1);assert.equal(h.ids.consent.checked,true);assert.match(h.ids.result.textContent,/not confirmed/);await h.pagehide();
});
test('oversize recorder data is discarded and its tracks/timer are released',async()=>{
  const h=harness();await h.clickRecord();await h.recorders[0].fire('dataavailable',{data:new Blob([new Uint8Array(4*1024*1024+1)])});await h.recorders[0].finish();assert.equal(h.voices(),0);assert.match(h.ids.result.textContent,/exceeded 4 MB/);assert.equal(h.streams[0].track.stopped,true);assert.equal(h.timers.size,0);await h.pagehide();
});

test('standalone Escape preserves a usable draft and permits a confirmed submission',async()=>{
  const h=harness({standalone:true});await h.window.fire('keydown',{key:'Escape'});
  const controls=[h.ids.send.disabled,h.ids.record.disabled,h.ids.pictures.disabled,h.ids['feedback-text'].disabled],draft=h.ids['feedback-text'].value;
  const submit=h.submit();await flush();const posts=h.requests.length;for(const request of h.requests)request.reply();await submit;await h.pagehide();
  assert.deepEqual(controls,[false,false,false,false]);assert.equal(draft,'Synthetic local feedback');assert.equal(posts,1);assert.equal(h.ids['feedback-text'].value,'');
});
test('embedded Escape still cleans previews and requests its parent to close',async()=>{
  const h=harness();await h.choose([picture()]);await h.window.fire('keydown',{key:'Escape'});assert.equal(h.activeUrls.size,0);assert.equal(h.parent.messages.length,1);assert.equal(h.parent.messages[0][0].type,'streamio:feedback-close');assert.equal(h.parent.messages[0][1],'https://fixture.invalid');assert.equal(h.requests.length,0);
});
