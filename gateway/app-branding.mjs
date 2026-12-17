// Only nonsecret installation metadata is available without a website session.
// Keep this an exact allowlist; application code, accounts and media stay private.
export const APP_BRANDING_PREFIX = '/branding/sahlio-opaque-20261117-c651a744';
const ICON_NAMES = [
  ...[16, 32, 48, 64, 128, 180, 192, 256, 512, 1024].map(size => 'icon-' + size + '.png'),
  'apple-touch-icon.png', 'maskable-1024.png', 'favicon.ico',
];
const PUBLIC_ASSETS = new Map([
  ['/manifest.json', { type: 'application/manifest+json', maximum: 64 * 1024, manifest: true }],
  ...ICON_NAMES.map(name => [APP_BRANDING_PREFIX + '/' + name, {
    type: name.endsWith('.ico') ? 'image/vnd.microsoft.icon' : 'image/png',
    maximum: 4 * 1024 * 1024, manifest: false,
  }]),
]);

export const APP_INSTALL_HEAD = [
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="Sahilo">',
  '<meta name="theme-color" content="#08080c">',
  '<link rel="manifest" href="/manifest.json" crossorigin="use-credentials">',
  '<link rel="icon" type="image/x-icon" href="' + APP_BRANDING_PREFIX + '/favicon.ico">',
  '<link rel="apple-touch-icon" sizes="180x180" href="' + APP_BRANDING_PREFIX + '/apple-touch-icon.png">',
].join('');

function acceptedType(value, asset) {
  const type = String(value || '').split(';')[0].trim().toLowerCase();
  return asset.manifest
    ? type === 'application/json' || type === 'application/manifest+json'
    : type === asset.type || (asset.type === 'image/vnd.microsoft.icon' && type === 'image/x-icon');
}

async function readBounded(response, maximum) {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum))
    throw new Error('Invalid installation asset size.');
  const chunks = [];
  let size = 0;
  if (!response.body) return Buffer.alloc(0);
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) throw new Error('Installation asset is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function validBody(bytes, asset) {
  if (asset.manifest) {
    try {
      const manifest = JSON.parse(bytes.toString('utf8'));
      return manifest !== null && !Array.isArray(manifest) && typeof manifest === 'object';
    } catch { return false; }
  }
  if (asset.type === 'image/png')
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  return bytes.length >= 6 && bytes.readUInt32LE(0) === 0x00010000 && bytes.readUInt16LE(4) > 0;
}

export function createPublicAppMetadata({ webTarget, fetchImpl = fetch }) {
  return async (req, res, next) => {
    // Raw path equality rejects query aliases, encoded names and traversal forms.
    const asset = PUBLIC_ASSETS.get(req.originalUrl);
    if (!asset) return next();
    if (req.headers.origin && req.headers.origin !== req.siteOrigin)
      return res.status(403).type('text').send('Request origin rejected.');
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.set('Allow', 'GET, HEAD');
      return res.status(405).type('text').send('Only GET and HEAD are supported.');
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, 5000);
    timeout.unref();
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      // Never forward client cookies, authentication, identity, ranges or redirects.
      const response = await fetchImpl(new URL(req.originalUrl, webTarget), {
        method: req.method, headers: { Accept: asset.type },
        credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      if (response.status !== 200 || !acceptedType(response.headers.get('content-type'), asset)) {
        await response.body?.cancel();
        throw new Error('Installation asset is unavailable.');
      }
      const bytes = await readBounded(response, asset.maximum);
      if (req.method !== 'HEAD' && !validBody(bytes, asset))
        throw new Error('Invalid installation asset.');
      if (res.destroyed) return;
      res.set({
        'Content-Type': asset.type + (asset.manifest ? '; charset=utf-8' : ''),
        'Cache-Control': asset.manifest ? 'no-store' : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.status(200).end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      if (!res.destroyed && !res.headersSent)
        res.status(502).set('Cache-Control', 'no-store').type('text').send('App installation details are temporarily unavailable.');
    } finally {
      clearTimeout(timeout);
      controller.abort();
      req.off('aborted', abort);
      res.off('close', abort);
    }
  };
}
