const test = require('node:test');
const assert = require('node:assert/strict');
const { discoveryCopy } = require('../src/routes/Board/discoveryCopy');
test('Arabic locale variants select complete RTL copy and preserve title/threshold arguments', () => {
 const en=discoveryCopy('en-US'), ar=discoveryCopy('ar-SA');
 assert.equal(ar,discoveryCopy('AR'));assert.equal(ar.direction,'rtl');assert.equal(en.direction,'ltr');
 assert.deepEqual(Object.keys(ar).sort(),Object.keys(en).sort());
 for(const [key,value] of Object.entries(ar)) {
  if(key==='direction')continue;
  const text=typeof value==='function'?value('Example', 'Kind', 8.1):value;
  assert.match(text,/[\u0600-\u06ff]/,key);
 }
 assert.match(ar.classicsIntro(2006),/2006/);assert.match(ar.classicsIntro(2006),/7\.5/);
 assert.match(ar.card('Example','Kind',8.1),/Example.*Kind.*8\.1/);
 assert.equal(discoveryCopy(undefined),en);assert.equal(discoveryCopy('en'),en);
});
