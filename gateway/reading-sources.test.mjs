import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountReadingSources } from './reading-sources.mjs';

const owner = 'a'.repeat(64);
const rss = '<rss xmlns:nyaa="https://nyaa.si/xmlns/nyaa"><channel>' + Array.from({length:75}, (_,i) => `<item><title>Volume ${i+1}</title><link>https://nyaa.si/download/${i+1}.torrent</link><guid isPermaLink="true">https://nyaa.si/view/${i+1}</guid><nyaa:infoHash>${String(i+1).padStart(40,'0')}</nyaa:infoHash><nyaa:seeders>3</nyaa:seeders><nyaa:size>6.3 MiB</nyaa:size></item>`).join('') + '</channel></rss>';

test('reading index binds account/origin, pages the actual feed once, and only fetches fixed metainfo paths', async () => {
  const calls = [];
  let body = rss;
  const app = express();
  mountReadingSources(app, {
    requireAuth: (req,res,next) => { if (req.headers['x-test-owner']) { req.auth = { accountId: req.headers['x-test-owner'] }; next(); } else res.sendStatus(401); },
    originCheck: (req,res,next) => req.headers.origin === 'http://reader.test' ? next() : res.sendStatus(403),
    fetchImpl: async (url, options) => {
      calls.push(String(url)); assert.equal(options.redirect,'error'); assert.ok(options.signal);
      const u = new URL(url); assert.equal(u.origin,'https://nyaa.si');
      if (u.pathname === '/') { assert.equal(u.searchParams.get('c'),'3_0'); return new Response(body); }
      assert.equal(u.pathname,'/download/42.torrent'); return new Response('d4:infodee', {headers:{'content-type':'application/x-bittorrent'}});
    },
  });
  const server = app.listen(0,'127.0.0.1'); await new Promise(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${server.address().port}/reading-sources/`;
  const headers = {'content-type':'application/json',origin:'http://reader.test','x-test-owner':owner,'x-streamio-account':owner};
  const post = (path,data,extra={}) => fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(data)});
  try {
    assert.equal((await post('search',{query:'test',kind:'manga',page:1},{'x-test-owner':''})).status,401);
    assert.equal((await post('search',{query:'test',kind:'manga',page:1},{origin:'http://evil.test'})).status,403);
    assert.equal((await post('search',{query:'test',kind:'manga',page:1},{'x-streamio-account':'b'.repeat(64)})).status,409);
    assert.equal((await post('torrent',{id:'https://evil.test/42'})).status,400);
    assert.equal(calls.length,0);
    const pages=[];
    for(let page=1;page<=3;page++) {
      const response=await post('search',{query:'test',kind:'manga',page});assert.equal(response.status,200);
      const result=await response.json();assert.equal(result.page,page);assert.equal(result.items.length,25);assert.equal(result.hasNextPage,page<3);pages.push(...result.items);
    }
    assert.equal(new Set(pages.map(item=>item.id)).size,75);assert.equal(calls.length,1);
    assert.equal(pages[0].sourceUrl,'https://nyaa.si/view/1');assert.equal(pages[0].seeders,3);assert.ok(pages[0].size>6*1024*1024);
    const metadata=await post('torrent',{id:'42'});assert.equal(metadata.status,200);assert.match(metadata.headers.get('content-type'),/application\/x-bittorrent/);assert.equal(await metadata.text(),'d4:infodee');
    body='<!DOCTYPE rss [<!ENTITY payload "unsafe">]><rss><channel/></rss>';
    assert.notEqual((await post('search',{query:'different',kind:'books',page:1})).status,200);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
