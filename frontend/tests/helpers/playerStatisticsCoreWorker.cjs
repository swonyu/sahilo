// Owned in-memory statistics fixture: no fetch reaches the network.
const fs=require('node:fs'),path=require('node:path');
const {parentPort}=require('node:worker_threads');
const {createRequire}=require('node:module');
const ownedRequire=createRequire(path.resolve(__dirname, '../../package.json'));
global.self=global;
global.WorkerGlobalScope=class{static [Symbol.hasInstance](v){return v===global;}};
global.location={href:'https://settings-fixture.invalid/worker.js'};
const infoHash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const pendingStatistics=[];
const files=[{name:'Owned episode A.mp4',path:'Owned episode A.mp4',length:20000000,offset:0},{name:'Owned episode B.mp4',path:'Owned episode B.mp4',length:1000000000,offset:20000000}];
function statistics(fileIdx){return {name:'Owned two-file fixture',infoHash,files,sources:[],
opts:{connections:20,dht:false,growler:{flood:0,pulse:0},handshakeTimeout:2000,path:'/owned-memory-only',peerSearch:{max:0,min:0,sources:[]},swarmCap:{maxSpeed:0,minPeers:0},timeout:5000,tracker:false,virtual:true},
downloadSpeed:1000000,uploadSpeed:0,downloaded:1000000,uploaded:0,unchoked:0,peers:8,queued:0,unique:0,connectionTries:0,peerSearchRunning:false,
streamLen:files[fileIdx].length,streamName:files[fileIdx].name,streamProgress:fileIdx===0?.85:.2,swarmConnections:1,swarmPaused:false,swarmSize:1};}
global.fetch=async request=>{
 const url=String(request?.url||request);parentPort.postMessage({fixture:'blocked-request',url});
 const match=new RegExp('^http://127\\.0\\.0\\.1:11470/'+infoHash+'/(0|1)/stats\\.json$').exec(url);
 if(match){if(Number(match[1])===1)await new Promise(resolve=>pendingStatistics.push(resolve));return new Response(JSON.stringify(statistics(Number(match[1]))),{status:200,headers:{'Content-Type':'application/json'}});}
 if(url.startsWith('https://continuity-fixture.invalid/meta/series/qa-continuity.json'))
  return new Response(JSON.stringify({meta:{id:'qa-continuity',type:'series',name:'Owned continuity fixture',videos:[1,2].map(episode=>({id:'qa-continuity:1:'+episode,title:'Episode '+episode,season:1,episode,released:'2020-01-01T00:00:00.000Z'}))}}),{status:200,headers:{'Content-Type':'application/json'}});
 throw Error('Owned statistics fixture: all other network requests blocked');
};
console.error=(...args)=>parentPort.postMessage({fixture:'core-error',args});
const listeners=new Map();
global.addEventListener=(name,fn)=>{if(name!=='message')throw Error('Unexpected listener '+name);const wrap=data=>fn({data});listeners.set(fn,wrap);parentPort.on('message',wrap);};
global.removeEventListener=(name,fn)=>{parentPort.off(name,listeners.get(fn));listeners.delete(fn);};
global.postMessage=data=>parentPort.postMessage(data);
require.extensions['.wasm']=(module,filename)=>{module.exports=fs.readFileSync(filename);};
ownedRequire('@stremio/stremio-core-web/worker.js');
// Release owned file-B HTTP replies only after capturing the real pending model.
// This avoids a wall-clock race under parallel test load; core logic is untouched.
const initialize=global.init;
global.init=async (...args)=>{
 await initialize(...args);
 const getState=global.getState;
 global.getState=async model=>{
  const snapshot=await getState(model);
  if(model==='streaming_server'&&pendingStatistics.length){
   const replies=pendingStatistics.splice(0);
   queueMicrotask(()=>replies.forEach(resolve=>resolve()));
  }
  return snapshot;
 };
};
