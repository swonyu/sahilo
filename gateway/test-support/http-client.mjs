import http from 'node:http';

// These clients and their owned loopback HTTP servers share an event loop.
// A client-side connect does not mean the server has accepted the socket. Keep
// each admission until that exact server socket is observed, without limiting
// outstanding HTTP work or waiting for a response.
export function createFixtureClient(baseUrl, { server, headers = {}, maxConnecting = 16 } = {}) {
  if (!Number.isSafeInteger(maxConnecting) || maxConnecting < 1)
    throw new RangeError('maxConnecting must be a positive integer');
  const origin = new URL(baseUrl);
  const address = server?.address?.();
  if (origin.protocol !== 'http:' || !(server instanceof http.Server) ||
      !server.listening || !address || address.address !== '127.0.0.1' ||
      origin.hostname !== address.address || Number(origin.port || 80) !== address.port ||
      origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
    throw new TypeError('Fixture client requires its listening IPv4 loopback HTTP server and origin');
  const agent = new http.Agent({ keepAlive: true });
  const pending = [], jobs = new Set(), admissions = new Set();
  const accepted = new Map(), waiting = new Map(), knownSockets = new WeakSet(), seenAccepted = new WeakSet();
  let draining = false, closed = false;
  const clientKey = socket => socket.localAddress && socket.localPort && `${socket.localAddress}:${socket.localPort}`;
  const serverKey = socket => socket.remotePort && `${socket.remoteAddress}:${socket.remotePort}`;

  function forgetAccepted(key, entry) {
    entry.socket.removeListener('close', entry.onClose);
    if (accepted.get(key) === entry) accepted.delete(key);
  }

  function match(job) {
    if (!admissions.has(job) || closed) return;
    const key = clientKey(job.socket);
    if (!key) return;
    if (job.key && job.key !== key && waiting.get(job.key) === job) waiting.delete(job.key);
    job.key = key;
    waiting.set(key, job);
    if (job.socket.connecting) return;
    const entry = accepted.get(key);
    if (!entry || entry.socket.destroyed) return;
    forgetAccepted(key, entry);
    knownSockets.add(job.socket);
    release(job);
  }

  function onConnection(socket) {
    if (closed || socket.destroyed || seenAccepted.has(socket)) return;
    const key = serverKey(socket);
    if (!key) return;
    seenAccepted.add(socket);
    const previous = accepted.get(key);
    if (previous?.socket === socket) return;
    if (previous) forgetAccepted(key, previous);
    const entry = { socket, onClose: () => forgetAccepted(key, entry) };
    accepted.set(key, entry);
    socket.once('close', entry.onClose);
    const job = waiting.get(key);
    if (job) match(job);
  }
  server.on('connection', onConnection);

  function drain() {
    if (closed || draining) return;
    draining = true;
    try {
      while (pending.length && admissions.size < maxConnecting && !closed) {
        const job = pending.shift();
        if (!jobs.has(job)) continue;
        admissions.add(job);
        try {
          const req = job.req = http.request(baseUrl + job.route, {
            method: job.args.method || 'GET',
            headers: { ...headers, ...job.args.headers },
            agent,
          }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('error', (error) => finish(job, error));
            res.on('end', () => {
              try {
                const responseHeaders = new Headers();
                for (let i = 0; i < res.rawHeaders.length; i += 2)
                  responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
                finish(job, null, new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), {
                  status: res.statusCode,
                  headers: responseHeaders,
                }));
              } catch (error) {
                finish(job, error);
              }
            });
          });
          req.on('socket', (socket) => {
            if (!admissions.has(job)) return;
            job.socket = socket;
            if (knownSockets.has(socket)) return release(job);
            job.onConnect = () => match(job);
            job.onClose = () => release(job);
            socket.once('connect', job.onConnect);
            socket.once('close', job.onClose);
            match(job);
          });
          req.on('error', (error) => {
            // A terminal transport failure is not an acceptance and is never
            // retried, even if this request was already rejected by its signal.
            finish(job, error);
            release(job);
          });
          req.end(job.args.body ? String(job.args.body) : undefined);
        } catch (error) {
          finish(job, error);
          release(job);
        }
      }
    } finally {
      draining = false;
    }
  }

  function release(job) {
    if (!admissions.delete(job)) return;
    if (job.key && waiting.get(job.key) === job) waiting.delete(job.key);
    if (job.onConnect) {
      job.socket.removeListener('connect', job.onConnect);
      job.socket.removeListener('close', job.onClose);
    }
    if (job.error) job.req?.destroy(job.error);
    drain();
  }

  function finish(job, error, response) {
    if (!jobs.delete(job)) return;
    job.args.signal?.removeEventListener('abort', job.abort);
    job.error = error;
    // Destroy immediately on cancellation; only the socket's terminal event
    // (or its matching accept) can dispose of an outstanding admission.
    if (error) job.req?.destroy(error);
    if (error) job.reject(error);
    else job.resolve(response);
  }

  return {
    request(route, args = {}) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(new Error('Fixture HTTP client is closed'));
        if (typeof route !== 'string' || !route.startsWith('/') ||
            new URL(baseUrl + route).origin !== origin.origin)
          return reject(new TypeError('Fixture request must use a path on its owned server'));
        const job = { route, args, resolve, reject };
        job.abort = () => {
          const reason = args.signal.reason;
          finish(job, reason instanceof Error ? reason : new Error('Fixture request aborted', { cause: reason }));
        };
        jobs.add(job);
        if (args.signal?.aborted) return job.abort();
        args.signal?.addEventListener('abort', job.abort, { once: true });
        pending.push(job);
        drain();
      });
    },
    close() {
      closed = true;
      server.removeListener('connection', onConnection);
      for (const [key, entry] of accepted) forgetAccepted(key, entry);
      pending.length = 0;
      const error = new Error('Fixture HTTP client is closed');
      for (const job of jobs) finish(job, error);
      for (const job of admissions) {
        job.req?.destroy(error);
        release(job);
      }
      agent.destroy();
    },
  };
}
