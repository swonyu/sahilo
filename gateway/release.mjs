import { readFileSync } from 'node:fs';

// The gateway supplies the same release label to login and app clients.
const metadata = JSON.parse(readFileSync(new URL('./release.json', import.meta.url), 'utf8'));
export const appRelease = Object.freeze({
  ...metadata,
  label: `${metadata.channel === 'beta' ? 'Beta' : 'Stable'} · v${metadata.version}`,
});
