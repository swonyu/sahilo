// Owned continuity fixture. Every fetch is answered in memory or rejected.
const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');
const { createRequire } = require('node:module');
const ownedRequire = createRequire(require('node:path').resolve(__dirname, '../../package.json'));
global.self = global;
global.WorkerGlobalScope = class { static [Symbol.hasInstance](value) { return value === global; } };
global.location = { href: 'https://settings-fixture.invalid/worker.js' };
global.fetch = async request => {
    const url = String(request?.url || request);
    parentPort.postMessage({ fixture: 'blocked-request', url });
    if (url.startsWith('https://continuity-fixture.invalid/meta/series/qa-continuity.json')) {
        return new Response(JSON.stringify({ meta: {
            id: 'qa-continuity', type: 'series', name: 'Owned continuity fixture',
            videos: [1, 2].map(episode => ({
                id: 'qa-continuity:1:' + episode, title: 'Episode ' + episode,
                season: 1, episode, released: '2020-01-01T00:00:00.000Z'
            }))
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw Error('Offline continuity audit: network blocked');
};
console.error = (...args) => parentPort.postMessage({ fixture: 'core-error', args });
const listeners = new Map();
global.addEventListener = (name, fn) => {
    if (name !== 'message') throw Error('Unexpected worker listener ' + name);
    const wrapper = data => fn({ data }); listeners.set(fn, wrapper); parentPort.on('message', wrapper);
};
global.removeEventListener = (name, fn) => {
    parentPort.off(name, listeners.get(fn)); listeners.delete(fn);
};
global.postMessage = data => parentPort.postMessage(data);
require.extensions['.wasm'] = (module, filename) => { module.exports = fs.readFileSync(filename); };
ownedRequire('@stremio/stremio-core-web/worker.js');
