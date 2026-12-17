// HTTP requests cannot change this setting. Provider transports are off unless
// the person starting the gateway explicitly enables remote sources.
export const remoteSourcesEnabled = () => process.env.SAHILO_ALLOW_REMOTE === '1';

export function requireProviderAccess() {
  if (!remoteSourcesEnabled()) throw Error('remote_sources_disabled');
}

export async function providerFetch(...args) {
  requireProviderAccess();
  return globalThis.fetch(...args);
}

// Browsers enforce all policies sent in the response. Keep any stricter route
// policy, including the account pages' form and framing restrictions.
export const localPolicy = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "form-action 'self'",
  "base-uri 'self'",
].join('; ');

export function localHeaders(_req, res, next) {
  const sendHeaders = res.writeHead;
  res.writeHead = function (...args) {
    this.appendHeader('Content-Security-Policy', localPolicy);
    this.setHeader('X-DNS-Prefetch-Control', 'off');
    return sendHeaders.apply(this, args);
  };
  next();
}
