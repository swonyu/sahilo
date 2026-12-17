const EventEmitter = require('eventemitter3');
const withHTMLSubtitles = require('@stremio/stremio-video/src/withHTMLSubtitles/withHTMLSubtitles');
const output = document.getElementById('result');
let base;
class FixtureVideo extends EventEmitter {
    constructor(options) { super(); base = this; this.media = document.createElement('video'); this.media.muted = true; this.media.playsInline = true; this.media.controls = true; this.media.width = 400; options.containerElement.appendChild(this.media); }
    dispatch(action) {
        if (action.type === 'command' && action.commandName === 'load') this.media.src = 'clock.mp4';
        if (action.type === 'setProp') this.emit('propChanged', action.propName, action.propValue);
    }
}
FixtureVideo.manifest = { name: 'HTMLVideo', props: ['time', 'paused', 'buffering', 'playbackSpeed', 'subtitlesTracks', 'selectedSubtitlesTrackId'], events: ['propChanged', 'propValue', 'error'], commands: [] };
const Wrapper = withHTMLSubtitles(FixtureVideo);
const player = new Wrapper({ containerElement: document.getElementById('player') });
const state = {}; Wrapper.manifest.props.forEach(propName => player.dispatch({ type: 'observeProp', propName }));
player.on('propChanged', (name,value) => { state[name] = value; });
const command = (name,args) => player.dispatch({ type: 'command', commandName: name, commandArgs: args });
const set = (name,value) => player.dispatch({ type: 'setProp', propName: name, propValue: value });
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const deadline = (promise, name) => new Promise((resolve,reject) => { const timer=setTimeout(() => reject(Error(name + ' timed out')),10000); promise.then(value=>{ clearTimeout(timer);resolve(value); },error=>{clearTimeout(timer);reject(error);}); });
const frames = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); };
const seek = async seconds => { const done = new Promise(resolve => base.media.addEventListener('seeked', resolve, { once:true })); base.media.currentTime = seconds; await deadline(done, 'seek'); await frames(); };
const text = () => document.getElementById('player').innerText.trim();
const results = [];
function check(name,condition,details) { results.push({name,passed:!!condition,details}); if (!condition) throw Error(name + ': ' + JSON.stringify(details)); }
document.getElementById('start').onclick = async () => {
 try {
    document.getElementById('start').disabled = true; output.textContent = 'RUNNING';
    command('load',{stream:{}}); await deadline(new Promise(resolve => base.media.addEventListener('loadedmetadata',resolve,{once:true})), 'metadata');
    await seek(0.2); base.emit('propChanged','time',200); base.emit('propChanged','paused',true);
    command('addLocalSubtitles',{filename:'sync-fixture.srt',buffer:new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\nFirst cue\n\n2\n00:00:01,000 --> 00:00:03,000\nSecond cue\n\n3\n00:00:03,000 --> 00:00:05,000\nThird cue\n\n').buffer});
    const loaded = new Promise(resolve => player.on('extraSubtitlesTrackLoaded',resolve)); set('selectedExtraSubtitlesTrackId','LOCAL_0'); await deadline(loaded, 'subtitle load'); await frames();
    check('initial media cue',text()==='First cue',text());
    await base.media.play(); base.emit('propChanged','paused',false);
    await deadline((async()=>{ while(base.media.currentTime < 1.4) await wait(50); })(), 'playback'); await frames();
    check('playback with no forwarded timeupdate',text()==='Second cue', {time:base.media.currentTime,text:text()});
    base.media.pause(); await wait(2200); await frames();
    check('pause with delayed paused event',text()==='Second cue',{time:base.media.currentTime,text:text()});
    await seek(0.5); check('backward seek before timing event',text()==='First cue',{time:base.media.currentTime,text:text()});
    base.media.playbackRate=2; await base.media.play(); await deadline((async()=>{ while(base.media.currentTime < 3.3) await wait(50); })(), '2x playback'); base.media.pause(); await frames();
    check('2x actual media timeline',text()==='Third cue',{time:base.media.currentTime,text:text()});
    base.media.dispatchEvent(new Event('webkitbeginfullscreen'));
    const track=base.media.textTracks[0]; set('extraSubtitlesDelay',1000);
    check('real native TextTrack correction',track.cues.length===3 && track.cues[0].startTime===1,{count:track.cues.length,start:track.cues[0].startTime});
    for(let i=0;i<100;i++) set('extraSubtitlesDelay',i*100);
    check('real native track count bounded',base.media.textTracks.length===1 && track.cues.length===3,{tracks:base.media.textTracks.length,cues:track.cues.length});
    base.media.dispatchEvent(new Event('webkitendfullscreen')); command('destroy'); output.textContent=JSON.stringify({status:'PASS',results},null,2);
 } catch(error) { output.textContent=JSON.stringify({status:'FAIL',error:String(error),results},null,2); }
};
