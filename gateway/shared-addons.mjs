import { UserStore } from './store.mjs';
import { applySharedAddonPolicy, YOUTUBE_CHANNELS_ID } from './addon-policy.mjs';

export const SHARED_ADDON_LIMITS = Object.freeze({ count: 100, bytes: 256 * 1024, depth: 16, nodes: 20000 });
const fail = (message = 'Invalid add-on request.') => Object.assign(new Error(message), { status: 400 });
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stringList = value => Array.isArray(value) && value.every(item => typeof item === 'string');

// Keep arbitrary JSON fields for compatibility, but bound all of them, not only the manifest.
// Privacy classification of provider configuration is a separate policy from validation.
function boundedJSON(value) {
  let nodes = 0;
  const ancestors = new Set();
  const visit = (item, depth) => {
    if (++nodes > SHARED_ADDON_LIMITS.nodes || depth > SHARED_ADDON_LIMITS.depth)
      throw fail('Add-on configuration is too complex.');
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return;
    if (typeof item === 'string') {
      if (item.length > SHARED_ADDON_LIMITS.bytes) throw fail('Add-on configuration is too large.');
      return;
    }
    if (typeof item !== 'object' || ancestors.has(item)) throw fail();
    const prototype = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) throw fail();
    if (Object.keys(item).length > SHARED_ADDON_LIMITS.nodes) throw fail('Add-on configuration is too complex.');
    ancestors.add(item);
    for (const child of Object.values(item)) visit(child, depth + 1);
    ancestors.delete(item);
  };
  visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > SHARED_ADDON_LIMITS.bytes)
    throw fail('Add-on configuration is too large.');
}
function transportUrl(value, httpsOnly = false) {
  if (typeof value !== 'string' || !value.trim()) throw fail();
  let url;
  try { url = new URL(value); } catch { throw fail(); }
  if (!(httpsOnly ? url.protocol === 'https:' : ['https:', 'http:'].includes(url.protocol)) ||
      url.username || url.password || url.href.length >= 8000) throw fail();
  return url.href;
}
function normalizeAddon(addon, httpsOnly = false) {
  boundedJSON(addon);
  const manifest = addon?.manifest;
  if (!record(addon) || !record(manifest) || typeof manifest.id !== 'string' || !manifest.id || manifest.id.length > 200 ||
      typeof manifest.version !== 'string' || !manifest.version ||
      typeof manifest.name !== 'string' || !manifest.name.trim() || !stringList(manifest.types) ||
      (manifest.catalogs !== undefined && (!Array.isArray(manifest.catalogs) || manifest.catalogs.some(catalog =>
        !record(catalog) || typeof catalog.id !== 'string' || typeof catalog.type !== 'string'))) ||
      (manifest.idPrefixes !== undefined && manifest.idPrefixes !== null && !stringList(manifest.idPrefixes)) ||
      (manifest.resources !== undefined && (!Array.isArray(manifest.resources) || manifest.resources.some(resource =>
        typeof resource !== 'string' && (!record(resource) || typeof resource.name !== 'string' ||
          (resource.types !== undefined && resource.types !== null && !stringList(resource.types)) ||
          (resource.idPrefixes !== undefined && resource.idPrefixes !== null && !stringList(resource.idPrefixes)))))) ||
      (addon.flags !== undefined && (!record(addon.flags) || ['official', 'protected'].some(key =>
        addon.flags[key] !== undefined && typeof addon.flags[key] !== 'boolean')))) throw fail();
  return { ...addon, transportUrl: transportUrl(addon.transportUrl, httpsOnly) };
}
// Match the frontend's equivalence contract, including order-insensitive resource/type lists.
function manifestSignature(manifest) {
  return JSON.stringify({
    id: manifest.id, version: manifest.version, types: [...manifest.types].sort(),
    resources: (manifest.resources || []).map(resource => typeof resource === 'string' ? resource : {
      name: resource.name, types: resource.types ? [...resource.types].sort() : null,
      idPrefixes: resource.idPrefixes ? [...resource.idPrefixes].sort() : null,
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    idPrefixes: manifest.idPrefixes ? [...manifest.idPrefixes].sort() : null,
    catalogs: (manifest.catalogs || []).map(catalog => ({ id: catalog.id, type: catalog.type, name: catalog.name ?? null })),
  });
}
function normalizeBundle(addons, allowEmpty = false) {
  if (!Array.isArray(addons) || addons.length > SHARED_ADDON_LIMITS.count)
    throw fail('The shared add-on limit is 100.');
  if (!allowEmpty && !addons.length) throw fail('At least one shared add-on is required.');
  boundedJSON(addons);
  const unique = new Map();
  for (const item of addons) {
    const addon = normalizeAddon(item);
    const previous = unique.get(addon.transportUrl);
    if (previous && manifestSignature(previous.manifest) !== manifestSignature(addon.manifest))
      throw fail('Conflicting add-ons use the same URL.');
    unique.set(addon.transportUrl, previous?.flags?.protected
      ? { ...addon, flags: { ...addon.flags, protected: true } } : addon);
  }
  const normalized = [...unique.values()];
  boundedJSON(normalized);
  return normalized;
}
// Removal only needs identity: invalid/oversized legacy manifest fields must not trap an owner.
// Canonical aliases share protection; invalid legacy URLs can still be removed by exact string.
function identity(value) {
  try { return new URL(value).href; } catch { return value; }
}
function filtered(addons) {
  if (!Array.isArray(addons)) throw fail('Invalid shared add-on configuration.');
  return applySharedAddonPolicy(addons);
}
export function createSharedAddons({ filename, readDefaults }) {
  const store = new UserStore(filename);
  return {
    async read() {
      return normalizeBundle(filtered((await store.get('shared'))?.addons ?? (await readDefaults())), true);
    },
    async change(operation, addon) {
      if (!['install', 'uninstall'].includes(operation)) throw fail();
      let incoming;
      if (operation === 'install') {
        incoming = normalizeAddon(addon, true);
        if (incoming.manifest.id === YOUTUBE_CHANNELS_ID) throw fail();
      } else if (!record(addon) || typeof addon.transportUrl !== 'string' || !addon.transportUrl.length ||
          addon.transportUrl.length > SHARED_ADDON_LIMITS.bytes) throw fail();
      const key = identity((incoming || addon).transportUrl);
      const result = await store.update('shared', async (previous) => {
        const current = filtered(previous?.addons ?? (await readDefaults()));
        const matches = item => typeof item?.transportUrl === 'string' && identity(item.transportUrl) === key;
        const existing = current.filter(matches);
        const protectedAddon = existing.some(item => item.flags?.protected);
        if (operation === 'uninstall' && protectedAddon) throw fail('This core add-on cannot be removed.');
        let next = current.filter(item => !matches(item));
        if (operation === 'install') {
          next.push({ ...incoming, flags: { ...incoming.flags, ...(protectedAddon ? { protected: true } : {}) } });
          next = normalizeBundle(next);
        } else {
          // A valid bundle must remain valid. For already-invalid legacy state, allow only
          // strictly subtractive cleanup, even if another bad entry still needs removing.
          let wasValid = true;
          try { normalizeBundle(current); } catch { wasValid = false; }
          try { next = normalizeBundle(next); } catch (error) {
            if (wasValid || existing.length === 0) throw error;
          }
        }
        return { addons: next, updatedAt: new Date().toISOString() };
      });
      return result.addons;
    },
  };
}
