// Only public display metadata leaves the core search model. Never return its
// catalog descriptors, deep links, provider URLs, library, or account context.
const POSTER_HOSTS = new Set([
    'images.metahub.space', 'image.tmdb.org', 'artworks.thetvdb.com',
    'assets.fanart.tv', 'media.kitsu.io', 'cdn.myanimelist.net', 'm.media-amazon.com',
]);
const PUBLIC_ID = /^(?:tt\d{5,12}|(?:tmdb|kitsu):\d{1,12})$/;
// The pinned widget displays at most five cards in a native carousel.
const LIMIT = 5;

function publicPoster(poster) {
    const value = typeof poster === 'string' ? poster : poster?.src;
    if (typeof value !== 'string' || value.length > 2048) return null;
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || !POSTER_HOSTS.has(url.hostname) || url.port ||
            url.username || url.password || url.search || url.hash) return null;
        return url.href;
    } catch { return null; }
}

function releaseYears(item) {
    if (typeof item.releaseInfo === 'string' && /^\d{4}(?:\s*[-–]\s*(?:\d{4})?)?$/.test(item.releaseInfo.trim())) {
        return item.releaseInfo.trim();
    }
    if (typeof item.released === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(item.released)) return item.released.slice(0, 4);
    return null;
}

function publicSearchItems(catalogs, origin, limit = LIMIT) {
    let base;
    try {
        base = new URL(origin);
        if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password ||
            base.pathname !== '/' || base.search || base.hash) return [];
        if (base.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) return [];
    } catch { return []; }
    if (!Array.isArray(catalogs)) return [];
    const seen = new Set();
    const results = [];
    for (const catalog of catalogs.slice(0, 30)) {
        if (catalog?.content?.type !== 'Ready' || !Array.isArray(catalog.content.content)) continue;
        for (const item of catalog.content.content.slice(0, 100)) {
            if (!item || typeof item.id !== 'string' || !PUBLIC_ID.test(item.id) || !['movie', 'series'].includes(item.type) ||
                typeof item.name !== 'string') continue;
            const key = `${item.type}:${item.id}`;
            if (seen.has(key)) continue;
            // eslint-disable-next-line no-control-regex -- Reject or strip unsafe control characters.
            const title = item.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
            if (!title) continue;
            seen.add(key);
            const id = encodeURIComponent(item.id);
            const years = releaseYears(item);
            const result = {
                id: item.id, type: item.type, title,
                subtitle: `${item.type === 'movie' ? 'Movie' : 'Series'}${years ? ` · ${years}` : ''}`,
                buttons: [{ type: 'link', label: 'Open title', link: `${base.origin}/#/detail/${item.type}/${id}/${id}` }],
            };
            const poster = publicPoster(item.poster);
            if (poster) result.image_url = poster;
            results.push(result);
            if (results.length === limit) return results;
        }
    }
    return results;
}

function queryMatches(state, query) {
    if (!Array.isArray(state?.selected?.extra)) return false;
    const searches = state.selected.extra.filter((value) => Array.isArray(value) && value[0] === 'search');
    return searches.length === 1 && searches[0][1] === query;
}

function markdownForResults(results) {
    // Escape all ASCII punctuation recognized by Markdown, including HTML
    // delimiters. Only use URLs reconstructed/validated by publicSearchItems.
    const escape = (value) => String(value).replace(/[!-/:-@[-`{-~]/g, '\\$&');
    return results.map((item) => [
        `### [${escape(item.title)}](<${item.buttons[0].link}>)`,
        item.image_url ? `![${escape(item.title)}](<${item.image_url}>)` : null,
        escape(item.subtitle),
    ].filter(Boolean).join('\n\n')).join('\n\n');
}

function collectAssistantSearch(query, { core, origin, signal, timeoutMs = 8000, settleMs = 250, limit = LIMIT }) {
    if (typeof query !== 'string' || !query.trim() || query.length > 100 || signal?.aborted) {
        return Promise.resolve({ status: 'cancelled', results: [] });
    }
    return new Promise((resolve) => {
        let finished = false;
        let matched = false;
        let reading = false;
        let readAgain = false;
        let results = [];
        let settleTimer;
        let deadline;
        const finish = (status, items = results) => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            clearTimeout(settleTimer);
            signal?.removeEventListener('abort', aborted);
            core.off('state', changed);
            resolve({ status, results: items });
        };
        const aborted = () => finish('cancelled', []);
        const read = async () => {
            if (finished) return;
            if (reading) { readAgain = true; return; }
            reading = true;
            try {
                const state = await core.transport.getState('search');
                if (finished) return;
                // A newer state notification arrived while the bridge request
                // was pending. Read it before publishing this older snapshot.
                if (readAgain) return;
                if (!queryMatches(state, query)) {
                    if (matched) finish('cancelled', []);
                    return;
                }
                matched = true;
                results = publicSearchItems(state.catalogs, origin, limit);
                const complete = Array.isArray(state.catalogs) && state.catalogs.length > 0 &&
                    state.catalogs.every((catalog) => ['Ready', 'Err'].includes(catalog?.content?.type));
                if (results.length >= limit || complete) finish(results.length ? 'ready' : 'empty');
                else if (results.length && !settleTimer) settleTimer = setTimeout(() => finish('partial'), settleMs);
            } catch { finish('unavailable', []); }
            finally {
                reading = false;
                if (readAgain && !finished) { readAgain = false; read(); }
            }
        };
        const changed = (models) => {
            if (!Array.isArray(models) || !models.includes('search')) return;
            // The last snapshot may belong to a query the user has now left.
            // Invalidate it before awaiting the bridge's updated state.
            clearTimeout(settleTimer);
            settleTimer = undefined;
            results = [];
            read();
        };
        signal?.addEventListener('abort', aborted, { once: true });
        core.on('state', changed);
        deadline = setTimeout(() => {
            const current = reading || readAgain ? [] : results;
            finish(current.length ? 'partial' : 'timeout', current);
        }, timeoutMs);
        read();
    });
}

module.exports = { publicPoster, publicSearchItems, markdownForResults, collectAssistantSearch };
