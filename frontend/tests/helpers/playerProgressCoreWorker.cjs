const { parentPort } = require('node:worker_threads');
const { setMaxListeners } = require('node:events');

// The browser bridge multiplexes concurrent RPC responses on one EventTarget.
// This longer lifecycle fixture can briefly exceed Node's default threshold of
// ten while the core loads metadata and persists progress. Keep a bounded limit;
// the shared worker still reports all core errors and blocks every real fetch.
setMaxListeners(32, parentPort);
require('./continuityCoreWorker.cjs');
