// Browser-worker boundary for the real installed core. Network is always blocked;
// storage and events travel through the production Bridge to the test fixture.
const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');
global.self = global;
global.WorkerGlobalScope = class { static [Symbol.hasInstance](value) { return value === global; } };
global.location = { href: 'https://settings-fixture.invalid/worker.js' };
global.fetch = async request => {
    parentPort.postMessage({ fixture: 'blocked-request', url: String(request?.url || request) });
    throw Error('Offline settings test: network blocked');
};
console.error = (...args) => parentPort.postMessage({ fixture: 'core-error', args });
const listeners = new Map();
global.addEventListener = (name, fn) => {
    if (name !== 'message') throw Error('Unexpected worker listener ' + name);
    const wrapper = data => fn({ data });
    listeners.set(fn, wrapper);
    parentPort.on('message', wrapper);
};
global.removeEventListener = (name, fn) => {
    parentPort.off(name, listeners.get(fn));
    listeners.delete(fn);
};
global.postMessage = data => parentPort.postMessage(data);
require.extensions['.wasm'] = (module, filename) => { module.exports = fs.readFileSync(filename); };
require('@stremio/stremio-core-web/worker.js');
