import express from 'express';
import { fileURLToPath } from 'node:url';
import { createNewsRssReader } from './integrations/news-rss.mjs';
import { createTorboxRssManager, TorboxRssError } from './integrations/torbox.mjs';

export function mountFeeds(
  app,
  { requireAuth, originCheck, owners, integrationsDirectory, newsReader, torboxManager },
) {
  const news = newsReader || createNewsRssReader();
  const torbox = torboxManager || createTorboxRssManager({ directory: integrationsDirectory });
  const limits = new Map();
  const owner = (req, res, next) =>
    owners.has(req.auth.username)
      ? next()
      : res.status(403).json({ error: 'Only the owner can manage download feeds.' });
  const limit = (req, res, next) => {
    const now = Date.now();
    for (const [key, entry] of limits) if (entry.until <= now) limits.delete(key);
    const entry = limits.get(req.auth.username) || { count: 0, until: now + 15 * 60_000 };
    if (entry.count >= 12)
      return res.status(429).json({ error: 'Too many feed changes. Try again in a few minutes.' });
    entry.count++;
    limits.set(req.auth.username, entry);
    next();
  };
  const run = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (error) {
      // Provider error bodies and submitted feed URLs can contain credentials.
      if (error instanceof TorboxRssError) {
        const safe = new TorboxRssError(error.code);
        return res.status(safe.status).json({ error: safe.message });
      }
      const status =
        error.code === 'invalid_filter'
          ? 400
          : [400, 403, 404, 409, 429].includes(error.status)
            ? error.status
            : 503;
      const messages = {
        400: 'Check the feed fields and try again.',
        403: 'RSS requires a connected TorBox Pro account.',
        404: 'This feed is no longer available.',
        409: 'This feed changed. Refresh before trying again.',
        429: 'TorBox is busy. Try again shortly.',
        503: 'The feed service is unavailable. Try again shortly.',
      };
      res.status(status).json({ error: messages[status] });
    }
  };
  app.get('/rss', requireAuth, (_req, res) => res.redirect(303, '/feeds/'));
  app.use('/feeds', requireAuth, (_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    next();
  });
  app.get('/feeds/api/session', (req, res) => res.json({ owner: owners.has(req.auth.username) }));
  app.get(
    '/feeds/api/news',
    run((req) => news.read({ category: req.query.category, feed: req.query.feed })),
  );
  app.get(
    '/feeds/api/torbox',
    owner,
    run((req) => torbox.list(req.auth.username)),
  );
  app.get(
    '/feeds/api/torbox/:id/items',
    owner,
    run((req) => torbox.items(req.auth.username, req.params.id)),
  );
  const mutation = [owner, originCheck, express.json({ limit: '4kb', strict: true }), limit];
  app.post(
    '/feeds/api/torbox',
    ...mutation,
    run((req) => torbox.add(req.auth.username, req.body)),
  );
  app.post(
    '/feeds/api/torbox/:id/settings',
    ...mutation,
    run((req) => torbox.modify(req.auth.username, req.params.id, req.body)),
  );
  app.post(
    '/feeds/api/torbox/:id/control',
    ...mutation,
    run((req) => torbox.control(req.auth.username, req.params.id, req.body?.operation)),
  );
  app.get('/feeds', (req, res, next) =>
    req.path.endsWith('/') ? next() : res.redirect(303, '/feeds/'),
  );
  app.use(
    '/feeds',
    express.static(fileURLToPath(new URL('./feeds/', import.meta.url)), {
      dotfiles: 'deny',
      index: 'index.html',
      redirect: false,
      etag: false,
      lastModified: false,
    }),
  );
  app.use('/feeds', (_req, res) => res.status(404).json({ error: 'Not found.' }));
}
