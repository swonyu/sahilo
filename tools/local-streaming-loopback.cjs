// Loaded only into our owned Stremio server child. The signed bundle is unchanged.
'use strict';

const http = require('node:http');
const https = require('node:https');
const HOST = '127.0.0.1';
const DEFAULT_PORT = 11470;
const PORT = Number(process.env.STREAMIO_OWNED_ENGINE_PORT || DEFAULT_PORT);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error('Invalid owned engine port.');
const mainServers = new WeakSet();

function rejected(message) {
  const error = new Error(message);
  error.code = 'STREAMIO_LOCAL_BIND_REJECTED';
  return error;
}

function optionsFor(args) {
  const first = args[0];
  let port, backlog, callback;
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    if ('fd' in first || 'path' in first || 'handle' in first) throw rejected('HTTP socket handles and paths are not permitted.');
    port = first.port;
    backlog = first.backlog;
    if (typeof args[1] === 'function') callback = args[1];
    else if (args.length > 1) throw rejected('Unsupported HTTP listen arguments.');
  } else if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
    port = Number(first);
    for (const value of args.slice(1)) {
      if (typeof value === 'function') {
        if (callback) throw rejected('Multiple HTTP listen callbacks are not permitted.');
        callback = value;
      } else if (typeof value === 'number') {
        if (backlog !== undefined) throw rejected('Multiple HTTP listen backlogs are not permitted.');
        backlog = value;
      } else if (value !== undefined && typeof value !== 'string') throw rejected('Unsupported HTTP listen arguments.');
      // A supplied hostname is deliberately replaced with the fixed loopback host.
    }
  } else if (typeof first === 'function' && args.length === 1) {
    port = 0; callback = first;
  } else throw rejected('HTTP listeners require a numeric TCP port.');
  port = Number(port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw rejected('Invalid HTTP listen port.');
  if (backlog !== undefined && (!Number.isInteger(backlog) || backlog < 0)) throw rejected('Invalid HTTP listen backlog.');
  return { options: { port, host: HOST, exclusive: true, ...(backlog === undefined ? {} : { backlog }) }, callback };
}

for (const Server of [http.Server, https.Server]) {
  const original = Server.prototype.listen;
  Server.prototype.listen = function (...args) {
    const { options, callback } = optionsFor(args);
    if (options.port === DEFAULT_PORT) { mainServers.add(this); options.port = PORT; }
    if (mainServers.has(this) && options.port !== PORT) throw rejected('The main streaming API must keep its assigned port.');
    this.once('listening', () => {
      const address = this.address();
      if (!address || typeof address !== 'object' || address.address !== HOST
        || (mainServers.has(this) && address.port !== PORT)) {
        this.close();
        throw rejected('The streaming API did not bind the required loopback address.');
      }
      if (mainServers.has(this) && typeof process.send === 'function' && process.connected) {
        process.send({ kind: 'streamio-local-streaming-ready', address: HOST, port: PORT }, () => {});
      }
    });
    return original.call(this, options, ...(callback ? [callback] : []));
  };
}

// Bundle-created state and cache files remain private without changing the parent.
process.umask(0o077);
if (process.env.STREAMIO_LOCAL_STREAMING_CHILD === '1' && typeof process.send === 'function') {
  const stopOwnedGroup = () => {
    // The launcher creates this child as its own process-group leader.
    // An unexpected parent loss has no surviving supervisor to escalate later.
    try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(1); }
  };
  if (!process.connected) stopOwnedGroup();
  else process.once('disconnect', stopOwnedGroup);
}
