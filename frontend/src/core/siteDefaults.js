// Streamio Local setup additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const SETUP_ERROR = 'Your viewing setup could not be loaded. Retry to load your configured add-ons.';
const { queueSettingsUpdate } = require('./settingsUpdates');
const { isStandaloneConfig, configureRemoteSources } = require('../common/remoteSources');
const { withOfficialCatalogCapabilities } = require('./officialCatalogCapabilities');

const normalizedUrl = (value, origin) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(SETUP_ERROR);
    const url = new URL(value, origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(SETUP_ERROR);
    return url.href;
};

// Only the gateway's exact same-origin endpoint can replace direct-only playback.
const isSiteStreamingServer = (value, origin) => {
    try { return normalizedUrl(value) === `${origin}/server/`; }
    catch { return false; }
};

const sha256TransportUrl = async (value, origin) => {
    const canonical = normalizedUrl(value, origin);
    if (!globalThis.crypto?.subtle || typeof TextEncoder !== 'function') throw new Error(SETUP_ERROR);
    const bytes = new TextEncoder().encode(canonical);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

// Match the installed core's semantic extra shape, including omitted defaults.
// The core retains modern extra and legacy extraSupported as distinct forms.
const catalogExtraSignature = (catalog) => {
    const sorted = (values) => [...(values || [])].sort();
    if (Array.isArray(catalog.extra)) {
        return catalog.extra.map((extra) => ({
            name: extra.name, isRequired: extra.isRequired ?? false,
            options: sorted(extra.options), optionsLimit: extra.optionsLimit ?? 1,
        })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return { required: sorted(catalog.extraRequired), supported: sorted(catalog.extraSupported) };
};

const manifestSignature = (manifest) => JSON.stringify({
    id: manifest.id,
    version: manifest.version,
    types: [...manifest.types].sort(),
    resources: (manifest.resources || []).map((resource) => typeof resource === 'string' ? resource : {
        name: resource.name,
        types: resource.types ? [...resource.types].sort() : null,
        idPrefixes: resource.idPrefixes ? [...resource.idPrefixes].sort() : null,
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    idPrefixes: manifest.idPrefixes ? [...manifest.idPrefixes].sort() : null,
    catalogs: (manifest.catalogs || []).map((catalog) => ({ id: catalog.id, type: catalog.type,
        name: catalog.name ?? null, extra: catalogExtraSignature(catalog) })),
});

const stringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
// Validate the fields used by the core's chosen extra representation before any
// profile dispatch. Invalid modern entries can otherwise silently become legacy
// empty capabilities in the core and cause repeated reinstalls.
const validCatalogExtra = (catalog) => {
    if (catalog.extra !== undefined && catalog.extra !== null) {
        return Array.isArray(catalog.extra) && catalog.extra.every((extra) =>
            extra && typeof extra === 'object' && !Array.isArray(extra) && typeof extra.name === 'string'
            && (extra.isRequired === undefined || typeof extra.isRequired === 'boolean')
            && (extra.options === undefined || extra.options === null || stringList(extra.options))
            && (extra.optionsLimit === undefined || (Number.isInteger(extra.optionsLimit)
                && extra.optionsLimit >= 0 && extra.optionsLimit <= 0xffffffff)));
    }
    return (catalog.extraRequired === undefined || stringList(catalog.extraRequired))
        && (catalog.extraSupported === undefined || stringList(catalog.extraSupported));
};
const normalizeDescriptors = (descriptors, origin) => {
    if (!Array.isArray(descriptors) || descriptors.length > 100) throw new Error(SETUP_ERROR);
    const unique = new Map();
    for (const addon of descriptors) {
        const manifest = addon?.manifest;
        if (!manifest || typeof manifest.id !== 'string' || !manifest.id
            || typeof manifest.version !== 'string' || !manifest.version || !stringList(manifest.types)
            || (manifest.catalogs !== undefined && (!Array.isArray(manifest.catalogs) || manifest.catalogs.some((catalog) =>
                !catalog || typeof catalog.id !== 'string' || typeof catalog.type !== 'string' || !validCatalogExtra(catalog))))
            || (manifest.idPrefixes !== undefined && manifest.idPrefixes !== null && !stringList(manifest.idPrefixes))
            || (manifest.resources !== undefined && (!Array.isArray(manifest.resources) || manifest.resources.some((resource) =>
                typeof resource !== 'string' && (!resource || typeof resource.name !== 'string'
                    || (resource.types !== undefined && resource.types !== null && !stringList(resource.types))
                    || (resource.idPrefixes !== undefined && resource.idPrefixes !== null && !stringList(resource.idPrefixes))))))) {
            throw new Error(SETUP_ERROR);
        }
        const transportUrl = normalizedUrl(addon.transportUrl, origin);
        const normalized = withOfficialCatalogCapabilities({ ...addon, transportUrl });
        const previous = unique.get(transportUrl);
        if (previous && manifestSignature(previous.manifest) !== manifestSignature(normalized.manifest)) throw new Error(SETUP_ERROR);
        unique.set(transportUrl, normalized);
    }
    return [...unique.values()];
};
const isPrivateManifestUrl = (value, origin) => {
    const url = new URL(normalizedUrl(value, origin));
    return url.origin === origin && /^\/site-addon-resource\/[a-f0-9]{64}\/manifest\.json$/.test(url.pathname)
        && !url.search && !url.hash;
};
const validatePrivateDescriptors = (descriptors, origin) => {
    if (!descriptors.length || descriptors.some((addon) => {
        return !isPrivateManifestUrl(addon.transportUrl, origin)
            || typeof addon.legacyTransportHash !== 'string' || !/^[a-f0-9]{64}$/.test(addon.legacyTransportHash);
    })) throw new Error(SETUP_ERROR);
};
// Exact transport URLs observed in the installed Stremio 0.67.1 WASM default
// profile. Do not infer these from addon IDs or mutable `flags` metadata.
const REVIEWED_PUBLIC_DEFAULT_URLS = new Set([
    'https://v3-cinemeta.strem.io/manifest.json',
    'https://v3-channels.strem.io/manifest.json',
    'https://watchhub.strem.io/manifest.json',
    'https://caching.stremio.net/publicdomainmovies.now.sh/manifest.json',
    'https://opensubtitles-v3.strem.io/manifest.json',
    'http://127.0.0.1:11470/local-addon/manifest.json',
]);
const isReviewedPublicDefault = (value, origin) => REVIEWED_PUBLIC_DEFAULT_URLS.has(normalizedUrl(value, origin));

// Rewrite only exact provider URLs named by the authenticated server config,
// before the WASM core reads profile.addons. The core protects its own
// built-in descriptors from UninstallAddon, so an in-core cleanup is too late.
const preparePrivateAddonProfile = async ({ storage, origin, isManaged, fetchImpl = fetch, digest = sha256TransportUrl }) => {
    if (!isManaged()) return { migrated: false };
    let raw;
    try { raw = storage.getItem('profile'); } catch { throw new Error(SETUP_ERROR); }
    if (raw === null) return { migrated: false };
    let profile;
    try { profile = JSON.parse(raw); } catch { throw new Error(SETUP_ERROR); }
    if (!profile || typeof profile !== 'object' || Array.isArray(profile) || !Array.isArray(profile.addons)) {
        throw new Error(SETUP_ERROR);
    }
    if (profile.auth !== null && profile.auth !== undefined) throw new Error(SETUP_ERROR);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetchImpl('/site-config.json', {
            credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
            headers: { Accept: 'application/json' },
        });
        if (!response.ok) throw new Error(SETUP_ERROR);
        const config = await response.json();
        if (!config || typeof config !== 'object') throw new Error(SETUP_ERROR);
        if (config.privateAddonTransport !== true) return { migrated: false };
        if (config.sharedAddons !== true) throw new Error(SETUP_ERROR);
        const descriptors = normalizeDescriptors(config.addonDescriptors, origin);
        validatePrivateDescriptors(descriptors, origin);

        const byHash = new Map();
        for (const descriptor of descriptors) {
            const previous = byHash.get(descriptor.legacyTransportHash);
            if (previous && previous.transportUrl !== descriptor.transportUrl) throw new Error(SETUP_ERROR);
            byHash.set(descriptor.legacyTransportHash, descriptor);
        }
        let changed = false;
        const addons = [];
        const currentTransportUrls = new Set(profile.addons.filter((item) => typeof item?.transportUrl === 'string')
            .map((item) => normalizedUrl(item.transportUrl, origin)));
        const emittedMigrationUrls = new Set(currentTransportUrls);
        for (const installed of profile.addons) {
            if (!installed || typeof installed.transportUrl !== 'string') throw new Error(SETUP_ERROR);
            const canonicalDescriptor = descriptors.find((descriptor) =>
                normalizedUrl(installed.transportUrl, origin) === descriptor.transportUrl);
            if (canonicalDescriptor) {
                if (JSON.stringify(installed) !== JSON.stringify(canonicalDescriptor)) changed = true;
                addons.push(canonicalDescriptor);
                continue;
            }
            // Removed sources and credential rotations invalidate old opaque aliases.
            // Drop only this site's exact alias format before the core protects it.
            if (isPrivateManifestUrl(installed.transportUrl, origin)) {
                changed = true;
                continue;
            }
            const hash = await digest(installed.transportUrl, origin);
            const descriptor = byHash.get(hash);
            if (descriptor && normalizedUrl(installed.transportUrl, origin) !== descriptor.transportUrl) {
                if (!emittedMigrationUrls.has(descriptor.transportUrl)) {
                    addons.push(descriptor);
                    emittedMigrationUrls.add(descriptor.transportUrl);
                }
                changed = true;
            } else {
                if (!descriptor && !isReviewedPublicDefault(installed.transportUrl, origin)) throw new Error(SETUP_ERROR);
                addons.push(installed);
            }
        }
        if (!changed) {
            if (storage.getItem('profile') !== raw) throw new Error(SETUP_ERROR);
            return { migrated: false };
        }
        const nextProfile = { ...profile, addons };
        const serialized = JSON.stringify(nextProfile);
        try {
            // Digesting is asynchronous. Do not overwrite profile changes from
            // another tab that happened after the snapshot above.
            if (storage.getItem('profile') !== raw) throw new Error(SETUP_ERROR);
            storage.setItem('profile', serialized);
            if (storage.getItem('profile') !== serialized) throw new Error(SETUP_ERROR);
        } catch { throw new Error(SETUP_ERROR); }
        return { migrated: true };
    } catch {
        throw new Error(SETUP_ERROR);
    } finally {
        clearTimeout(timeout);
    }
};

// Add-ons are shared; this synchronizer never reads or writes library storage.
const createSiteDefaults = ({ transport, dispatchLocal, storage, origin, isManaged, fetchImpl = fetch, digest = sha256TransportUrl, onPrivateMigrationRequired = () => undefined }) => {
    let pending = null;
    let forcedPending = null;
    const readMarker = (key) => { try { return storage.getItem(key); } catch { return null; } };
    const writeMarker = (key, value) => { try { storage.setItem(key, value); } catch { /* An optional cache hint. */ } };
    const removeMarker = (key) => { try { storage.removeItem(key); } catch { /* Retain the existing guard when storage is unavailable. */ } };
    const guestProfile = async () => {
        const { profile } = await transport.getState('ctx');
        return profile.auth === null ? profile : null;
    };
    const matches = (installed, desired) => {
        try {
            return normalizedUrl(installed.transportUrl, origin) === desired.transportUrl
                && manifestSignature(installed.manifest) === manifestSignature(desired.manifest);
        } catch { return false; }
    };
    const apply = async (newGuest) => {
        if (await guestProfile() === null) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetchImpl('/site-config.json', {
                credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
                headers: { Accept: 'application/json' },
            });
            if (!response.ok) throw new Error(SETUP_ERROR);
            const config = await response.json();
            if (!config || typeof config !== 'object') throw new Error(SETUP_ERROR);
            // The local CLI starts without a shared catalog. Never treat an empty
            // server response or a remote account as that explicit loopback mode.
            const standalone = isStandaloneConfig(config, origin);
            configureRemoteSources(config, origin);
            if (isManaged() && config.sharedAddons !== true && !standalone) throw new Error(SETUP_ERROR);
            const privateAddonTransport = config.privateAddonTransport === true;
            let descriptors;
            try { descriptors = normalizeDescriptors(config.addonDescriptors ?? (isManaged() ? null : []), origin); }
            catch (error) {
                if (privateAddonTransport) onPrivateMigrationRequired?.();
                throw error;
            }
            if (privateAddonTransport && descriptors.some((addon) => addon.legacyTransportHash !== undefined
                && (typeof addon.legacyTransportHash !== 'string' || !/^[a-f0-9]{64}$/.test(addon.legacyTransportHash)))) {
                onPrivateMigrationRequired?.();
                throw new Error(SETUP_ERROR);
            }
            if (privateAddonTransport) {
                try { validatePrivateDescriptors(descriptors, origin); }
                catch (error) { onPrivateMigrationRequired?.(); throw error; }
            }
            if (isManaged() && descriptors.length === 0 && !standalone) throw new Error(SETUP_ERROR);
            if (privateAddonTransport) {
                const legacyHashes = new Set(descriptors.map((addon) => addon.legacyTransportHash).filter(Boolean));
                const current = await guestProfile();
                if (current === null) return;
                try {
                    for (const installed of current.addons || []) {
                        const installedUrl = normalizedUrl(installed.transportUrl, origin);
                        if (descriptors.some((desired) => desired.transportUrl === installedUrl)
                            || isReviewedPublicDefault(installedUrl, origin)) continue;
                        let hash;
                        try { hash = await digest(installed.transportUrl, origin); }
                        catch { throw new Error(SETUP_ERROR); }
                        if (legacyHashes.has(hash)) {
                            throw new Error(SETUP_ERROR);
                        }
                        throw new Error(SETUP_ERROR);
                    }
                } catch {
                    onPrivateMigrationRequired?.();
                    throw new Error(SETUP_ERROR);
                }
            }
            const revisionKey = `streamio-addon-defaults:${config.addonProfileKey ?? 'guest'}`;
            const changedRevision = config.sharedAddons && typeof config.addonDefaultsRevision === 'string'
                && readMarker(revisionKey) !== config.addonDefaultsRevision;
            const switchingToDirect = config.directPlayback === true && readMarker('streamio-direct-playback') !== '1';
            const serverUrl = switchingToDirect ? `${origin}/server/` : newGuest ? config.streamingServerUrl : null;
            // Validate the complete incoming bundle before changing any profile state.
            const server = typeof serverUrl === 'string' ? new URL(normalizedUrl(serverUrl, origin)) : null;
            if (server) {
                if (!server.pathname.endsWith('/')) server.pathname += '/';
                if (await guestProfile() === null) return;
                await transport.dispatch({ action: 'Ctx', args: { action: 'AddServerUrl', args: server.href } });
                const current = await guestProfile();
                if (current === null) return;
                if (!await queueSettingsUpdate(transport, null, { streamingServerUrl: server.href })) {
                    if (isManaged()) throw new Error(SETUP_ERROR);
                    return;
                }
            }
            for (const addon of descriptors) {
                const profile = await guestProfile();
                if (profile === null) return;
                if (!changedRevision && profile.addons?.some((installed) => matches(installed, addon))) continue;
                await dispatchLocal({ action: 'Ctx', args: { action: 'InstallAddon', args: addon } });
            }
            const installed = await guestProfile();
            if (installed === null) return;
            if (!descriptors.every((addon) => installed.addons?.some((current) => matches(current, addon)))) {
                throw new Error(SETUP_ERROR);
            }
            // Keep working add-ons until their replacements have been accepted by the core.
            if (config.sharedAddons) {
                for (const addon of installed.addons || []) {
                    if (await guestProfile() === null) return;
                    const isDesired = descriptors.some((desired) =>
                        desired.transportUrl === normalizedUrl(addon.transportUrl, origin));
                    if (!isDesired && !addon.flags?.protected) {
                        await dispatchLocal({ action: 'Ctx', args: { action: 'UninstallAddon', args: addon } });
                    }
                }
                const finalProfile = await guestProfile();
                if (finalProfile === null) return;
                for (const addon of finalProfile.addons || []) {
                    if (descriptors.some((desired) => desired.transportUrl === normalizedUrl(addon.transportUrl, origin))) continue;
                    if (!addon.flags?.protected) throw new Error(SETUP_ERROR);
                }
            }
            if (config.directPlayback === true) writeMarker('streamio-direct-playback', '1');
            else if (isManaged() && (config.directPlayback === undefined || config.directPlayback === false)
                && isSiteStreamingServer(config.streamingServerUrl, origin)) {
                removeMarker('streamio-direct-playback');
            }
            if (typeof config.addonDefaultsRevision === 'string') {
                writeMarker(revisionKey, config.addonDefaultsRevision);
            }
        } catch {
            // Native Stremio does not require this site's optional configuration endpoint.
            if (isManaged()) throw new Error(SETUP_ERROR);
        } finally {
            clearTimeout(timeout);
        }
    };
    const start = (newGuest) => {
        if (!pending) {
            const operation = apply(newGuest);
            pending = operation.finally(() => { if (pending === tracked) pending = null; });
            const tracked = pending;
        }
        return pending;
    };
    return (newGuest = false, forceAfterPending = false) => {
        if (!forceAfterPending) return forcedPending || start(newGuest);
        // Each post-write caller must get a request generation begun after its own call.
        // Serialize forced runs instead of joining a forced fetch that may predate this save.
        const previous = forcedPending || pending;
        const operation = Promise.resolve(previous).catch(() => undefined).then(() => {
            if (pending === previous) pending = null;
            return start(newGuest);
        });
        const tracked = operation.finally(() => { if (forcedPending === tracked) forcedPending = null; });
        forcedPending = tracked;
        return tracked;
    };
};

module.exports = { createSiteDefaults, preparePrivateAddonProfile, SETUP_ERROR };
