import { fileURLToPath } from 'node:url';
import { appRelease } from './release.mjs';

export function renderChangelog() {
  const version = appRelease.label.replace(/[<>&"']/g, '');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sahilo updates</title>' +
    '<link rel="stylesheet" href="/changelog-assets/changelog.css"></head>' +
    '<body><header class="site-header"><a href="/">Sahilo</a><a href="/account">Account</a></header>' +
    '<main><h1>Release notes</h1><h2>' + version + '</h2>' +
    '<p class="intro">This local edition includes the catalog, reader, account settings and playback tools.</p>' +
    '<p>Books, comics and licensed media are supplied separately. Some features require a configured source.</p>' +
    '</main></body></html>';
}

export function mountChangelog(app, { requireAuth }) {
  app.get(['/changelog', '/changelog/'], requireAuth, (_req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.set('Cache-Control', 'no-store').type('html').send(renderChangelog());
  });
  app.get('/changelog-assets/changelog.css', requireAuth, (_req, res) => {
    res.type('css').sendFile(fileURLToPath(new URL('./changelog-assets/changelog.css', import.meta.url)));
  });
}
