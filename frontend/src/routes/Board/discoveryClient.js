// Streamio Discovery additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Curated editorial seeds; all displayed facts and ratings come from Cinemeta at runtime.
// No streams, magnets, tokens, or playback requests are fetched here.
const { remoteSourcesAllowed } = require('../../common/remoteSources');
const SEEDS = [
    ['movie', 'tt0111161'], ['series', 'tt0903747'], ['series', 'tt0213338', true],
    ['movie', 'tt0068646'], ['series', 'tt0306414'], ['series', 'tt0877057', true],
    ['movie', 'tt0108052'], ['series', 'tt0141842'], ['series', 'tt2560140', true],
    ['movie', 'tt0050083'], ['series', 'tt0108778'], ['series', 'tt0388629', true],
];
const FIELDS = ['id', 'type', 'name', 'description', 'releaseInfo', 'runtime', 'imdbRating', 'links'];
const normalizeMeta = (meta, seed) => {
    if (!meta || meta.id !== seed[1] || meta.type !== seed[0] || typeof meta.name !== 'string') return null;
    const item = Object.fromEntries(FIELDS.map((field) => [field,
        field === 'links' ? (Array.isArray(meta.links) ? meta.links.filter((link) => link && typeof link === 'object') : [])
            : (typeof meta[field] === 'string' || typeof meta[field] === 'number' ? meta[field] : null)]));
    for (const field of ['background', 'logo', 'poster']) {
        item[field] = typeof meta[field] === 'string' ? meta[field].trim() || null : null;
    }
    item.posterShape = 'poster';
    item.genres = (Array.isArray(meta.genres) ? meta.genres : []).filter((value) => typeof value === 'string' && value.length <= 60).slice(0, 12);
    item.streamioAnime = seed[2] === true;
    item.deepLinks = { metaDetailsVideos: `#/detail/${meta.type}/${meta.id}`, metaDetailsStreams: null };
    return item;
};
const loadDiscovery = async ({ fetchImpl = fetch, signal, seeds = SEEDS, existingItems = [], onProgress = () => undefined } = {}) => {
    if (!Array.isArray(seeds) || seeds.length > 12 || seeds.some((seed) => !Array.isArray(seed) ||
        !['movie', 'series'].includes(seed[0]) || typeof seed[1] !== 'string' || !/^tt\d{1,12}$/.test(seed[1]))) {
        throw new TypeError('Invalid public metadata selection');
    }
    const selected = seeds.filter((seed, index) => seeds.findIndex((other) => other[0] === seed[0] && other[1] === seed[1]) === index);
    const items = selected.map((seed) => normalizeMeta(existingItems.find((item) => item.id === seed[1] && item.type === seed[0]), seed)).filter(Boolean);
    if (!remoteSourcesAllowed()) return { items, failures: 0, loading: false, fetchedAt: Date.now() };
    const pending = selected.filter((seed) => !items.some((item) => item.id === seed[1] && item.type === seed[0]));
    let failures = 0;
    let next = 0;
    const worker = async () => {
        while (next < pending.length && !signal?.aborted) {
            const seed = pending[next++];
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            const timer = setTimeout(abort, 10000);
            try {
                const response = await fetchImpl(`https://v3-cinemeta.strem.io/meta/${seed[0]}/${seed[1]}.json`, {
                    credentials: 'omit', signal: controller.signal, referrerPolicy: 'no-referrer',
                });
                if (!response.ok) throw new Error('Catalog unavailable');
                const item = normalizeMeta((await response.json()).meta, seed);
                if (!item) throw new Error('Invalid metadata');
                items.push(item);
            } catch (_) {
                if (!signal?.aborted) failures++;
            } finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
            }
            if (!signal?.aborted) onProgress({ items: items.slice(), failures, loading: true });
        }
    };
    await Promise.all([worker(), worker(), worker()]);
    // Preserve the caller's ranking despite out-of-order network completions.
    items.sort((a, b) => selected.findIndex((seed) => seed[0] === a.type && seed[1] === a.id) - selected.findIndex((seed) => seed[0] === b.type && seed[1] === b.id));
    return { items, failures, loading: false, fetchedAt: Date.now() };
};
module.exports = { SEEDS, normalizeMeta, loadDiscovery };
