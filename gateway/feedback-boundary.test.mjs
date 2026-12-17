// Synthetic attachment envelopes. No actual recording, personal media, or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSubmission, mountFeedback, LIMITS } from './feedback.mjs';
const voice = size => { const bytes = Buffer.alloc(size); bytes.write('OggS'); bytes.write('OpusHead', 28); return bytes; };
const image = size => { const bytes = Buffer.alloc(size); Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex').copy(bytes); return bytes; };
const file = (kind, bytes) => ({ kind, data: bytes.toString('base64') });
const submission = files => ({ text: 'Synthetic bounded attachment test', consent: true, files });
const badAttachment = data => submission([{kind:'voice',data}]);
const invalid400 = error => !(error instanceof RangeError) && error.status === 400;

test('feedback accepts exact 4 MiB voice limit and all three legal padding forms', () => {
  for (const size of [LIMITS.voiceBytes - 2, LIMITS.voiceBytes - 1, LIMITS.voiceBytes]) {
    const result = validateSubmission(submission([file('voice', voice(size))]));
    assert.equal(result.total, size); assert.equal(result.files[0].bytes.length, size);
  }
});
test('feedback rejects 4 MiB+ voice before storing without a stack overflow', () => {
  for (const extra of [1,2,3,1024]) assert.throws(() => validateSubmission(submission([file('voice',voice(LIMITS.voiceBytes+extra))])), invalid400);
});
test('feedback accepts two maximum pictures and one maximum voice: 8 MiB total', () => {
  const result = validateSubmission(submission([file('image',image(LIMITS.imageBytes)),file('image',image(LIMITS.imageBytes)),file('voice',voice(LIMITS.voiceBytes))]));
  assert.equal(result.total,LIMITS.totalBytes); assert.equal(result.files.length,3);
});
test('feedback rejects malformed base64 alphabet, length and padding', () => {
  const valid=voice(64).toString('base64');
  for(const data of [valid+'=',valid.slice(1),valid.replace(/A/,'_'),valid.replace(/A/,'-'),valid.replace(/A/,' '),valid.slice(0,4)+'='+valid.slice(5),valid.slice(0,-4)+'A===',valid+'\n','====','AA=A','A===','AAAA=','AA==AA==','%%%=',null,42]) assert.throws(()=>validateSubmission(badAttachment(data)),invalid400,String(data).slice(0,50));
});
test('feedback handles large malformed padding in bounded linear time without stack overflow', () => {
  const valid=voice(LIMITS.voiceBytes).toString('base64');
  for (const data of [valid.slice(0,-4)+'A===', valid.slice(0,valid.length/2)+'!'+valid.slice(valid.length/2+1), valid.slice(0,-1)+'_']) assert.throws(()=>validateSubmission(badAttachment(data)),invalid400);
});
test('feedback maximum-size HTTP submissions return success, invalid/oversized return400', async t => {
  const dir=await mkdtemp(join(tmpdir(),'feedback-boundary-')); const app=express();
  app.use((req,_res,next)=>{req.auth={username:req.get('x-fixture-user')||'fixture',accountId:req.get('x-fixture-user')||'fixture'};next();});
  const mod=mountFeedback(app,{requireAuth:(_q,_s,n)=>n(),originCheck:(q,s,n)=>q.get('origin')==='https://fixture.test'?n():s.status(403).end(),owners:new Set(['owner']),dataDirectory:dir});
  const server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));let counter=0;
  const call=async body=>{
    const user=`fixture${++counter}`;
    const page=await new Promise((resolve,reject)=>{const req=http.get({host:'127.0.0.1',port:server.address().port,path:'/feedback',headers:{'x-fixture-user':user}},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve(Buffer.concat(chunks).toString()));});req.on('error',reject);});
    const context=/data-context="([a-f0-9]{64})"/.exec(page)?.[1]||'';
    return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/feedback/api/reports',method:'POST',headers:{origin:'https://fixture.test','content-type':'application/json','x-fixture-user':user,'X-Streamio-Feedback-Context':context}},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));});req.on('error',reject);req.end(JSON.stringify(body));});
  };
  try{
    await t.test('4 MiB voice =>201',async()=>{const r=await call(submission([file('voice',voice(LIMITS.voiceBytes))]));assert.equal(r.status,201,r.body);});
    await t.test('4 MiB+1 voice =>400',async()=>{const r=await call(submission([file('voice',voice(LIMITS.voiceBytes+1))]));assert.equal(r.status,400,r.body);});
    await t.test('8 MiB combined attachments =>201',async()=>{const r=await call(submission([file('image',image(LIMITS.imageBytes)),file('image',image(LIMITS.imageBytes)),file('voice',voice(LIMITS.voiceBytes))]));assert.equal(r.status,201,r.body);});
    await t.test('malformed padding =>400',async()=>{const r=await call(badAttachment(voice(LIMITS.voiceBytes).toString('base64').slice(0,-4)+'A==='));assert.equal(r.status,400,r.body);});
  }finally{await mod.close();server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});
