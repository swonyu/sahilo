import { providerFetch } from './provider-policy.mjs';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const API = 'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url';
export function validSignedUrl(value, config) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'wss:' &&
      url.hostname === 'api.elevenlabs.io' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === '/v1/convai/conversation' &&
      url.searchParams.getAll('agent_id').length === 1 &&
      url.searchParams.get('agent_id') === config.agentId &&
      ['conversation_signature', 'conversation_id'].every(
        (key) => url.searchParams.getAll(key).length === 1 && Boolean(url.searchParams.get(key)),
      ) &&
      (!url.searchParams.has('branch_id') ||
        (url.searchParams.getAll('branch_id').length === 1 &&
          url.searchParams.get('branch_id') === config.branchId))
    );
  } catch {
    return false;
  }
}

export function mountAssistant(
  app,
  { requireAuth, originCheck, owners, filename, fetchSession = providerFetch },
) {
  const attempts = new Map();
  const ownerOnly = (req, res, next) =>
    owners.has(req.auth.username) ? next() : res.status(403).json({ code: 'owner_required' });
  app.post(
    '/assistant/session',
    requireAuth,
    ownerOnly,
    originCheck,
    express.json({ limit: '64b', strict: true }),
    async (req, res) => {
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      if (
        !req.is('application/json') ||
        !req.body ||
        Array.isArray(req.body) ||
        Object.keys(req.body).length
      )
        return res.status(400).json({ code: 'invalid_request' });
      const now = Date.now();
      const recent = (attempts.get(req.auth.username) || []).filter((t) => now - t < 900_000);
      if (recent.length >= 5)
        return res.status(429).set('Retry-After', '900').json({ code: 'rate_limited' });
      attempts.set(req.auth.username, [...recent, now]);
      let config;
      try {
        const content = await readFile(filename, 'utf8');
        if (content.length > 8192) throw Error();
        config = JSON.parse(content);
        if (
          !/^agent_[\w]+$/.test(config.agentId) ||
          !/^agtbrch_[\w]+$/.test(config.branchId) ||
          typeof config.apiKey !== 'string' ||
          !config.apiKey ||
          /\s/.test(config.apiKey)
        )
          throw Error();
      } catch {
        return res.status(503).json({ code: 'setup_required' });
      }
      try {
        const url = new URL(API);
        url.search = new URLSearchParams({
          agent_id: config.agentId,
          branch_id: config.branchId,
          include_conversation_id: 'true',
        });
        const upstream = await fetchSession(url, {
          headers: { 'xi-api-key': config.apiKey },
          redirect: 'manual',
          signal: AbortSignal.timeout(10000),
        });
        if (!upstream.ok) return res.status(502).json({ code: 'assistant_unavailable' });
        // Bound response consumption, including servers without Content-Length.
        const reader = upstream.body.getReader();
        let bytes = 0;
        const parts = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 16384) {
            await reader.cancel();
            throw Error();
          }
          parts.push(Buffer.from(value));
        }
        const result = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (!validSignedUrl(result.signed_url, config)) throw Error();
        return res.json({ signedUrl: result.signed_url, agentId: config.agentId });
      } catch {
        return res.status(502).json({ code: 'assistant_unavailable' });
      }
    },
  );
  app.use(
    '/assistant-assets',
    requireAuth,
    ownerOnly,
    express.static(fileURLToPath(new URL('./assistant-assets/', import.meta.url)), {
      dotfiles: 'deny',
      index: false,
      redirect: false,
      maxAge: '1d',
    }),
  );
}
