// Streamio Home additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// A bounded, explainable local ranker. These are product defaults, not trained model weights.
const { distinct, keyOf, ratingOf, yearOf, isAnime } = require('./discoveryPolicy');
const DAY = 86400000;
const DEFAULT_WEIGHTS = Object.freeze({ genre: 0.50, kind: 0.20, era: 0.10, quality: 0.15, exploration: 0.05, diversity: 0.12 });
const DEFAULT_POLICY = Object.freeze({ halfLifeDays: 45, meaningfulMs: 120000, recentDays: 90, maxCandidates: 600, maxHistory: 200 });
const bounded = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback;
const kindOf = (item) => isAnime(item) ? 'anime' : item.type;
const genresOf = (item) => [...new Set([
    ...(Array.isArray(item?.genres) ? item.genres : []),
    ...(Array.isArray(item?.links) ? item.links.filter((link) => String(link?.category).toLowerCase() === 'genres').map((link) => link.name) : []),
].filter((value) => typeof value === 'string' && value.length <= 60).map((value) => value.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
const weightsOf = (overrides = {}) => Object.fromEntries(Object.entries(DEFAULT_WEIGHTS)
    .map(([key, value]) => [key, bounded(overrides[key], 0, 1, value)]));
const engagementOf = (entry, now, policy) => {
    const watched = Math.max(0, Number(entry.timeWatched) || 0);
    const duration = Math.max(0, Number(entry.duration) || 0);
    const ratio = duration > 0 ? Math.min(1, watched / duration) : 0;
    const explicit = entry.flaggedWatched > 0;
    // A seek offset, a library add, or lastWatched alone is never an enjoyment signal.
    if (!explicit && (watched < policy.meaningfulMs || (duration > 0 && ratio < 0.08))) return 0;
    const engagement = explicit ? 1 : duration ? Math.min(1, ratio / 0.75) : Math.min(1, watched / 1200000);
    const age = Number.isFinite(entry.lastWatched) && entry.lastWatched > 0 ? Math.max(0, (now - entry.lastWatched) / DAY) : 365;
    return engagement * Math.pow(0.5, age / policy.halfLifeDays);
};
const hash = (value) => [...value].reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 2166136261);

function rankRecommendations(candidates, history = [], options = {}) {
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const policy = { ...DEFAULT_POLICY, halfLifeDays: bounded(options.halfLifeDays, 7, 180, DEFAULT_POLICY.halfLifeDays) };
    const weights = weightsOf(options.weights);
    const available = distinct(Array.isArray(candidates) ? candidates.slice(0, policy.maxCandidates) : []);
    const metadata = new Map(available.flatMap((item) => [[keyOf(item), item], [`${item.type}:${item.id}`, item]]));
    const genres = new Map(), kinds = new Map(), eras = new Map(), suppressed = new Set();
    let mass = 0, signals = 0;
    const add = (map, key, value) => map.set(key, (map.get(key) || 0) + value);
    for (const entry of history.slice(0, policy.maxHistory)) {
        const signal = engagementOf(entry, now, policy);
        if (signal <= 0) continue;
        const recent = entry.lastWatched > 0 && now - entry.lastWatched <= policy.recentDays * DAY;
        const completedMovie = entry.type === 'movie' && entry.duration > 0 && entry.timeWatched / entry.duration >= 0.85;
        const item = metadata.get(entry.key) || { type: entry.type };
        if (entry.flaggedWatched > 0 || completedMovie || recent) suppressed.add(keyOf(item) || entry.key);
        const tags = genresOf(item);
        for (const genre of tags) add(genres, genre, signal / Math.max(1, tags.length));
        add(kinds, kindOf(item), signal);
        const year = yearOf(item);
        if (year) add(eras, Math.floor(year / 10), signal);
        mass += signal;
        signals++;
    }
    const maxGenre = Math.max(1e-9, ...genres.values()), maxKind = Math.max(1e-9, ...kinds.values()), maxEra = Math.max(1e-9, ...eras.values());
    const confidence = Math.min(1, mass / 2);
    const day = Math.floor(now / DAY);
    const scored = available.filter((item) => !suppressed.has(keyOf(item))).map((item, originalIndex) => {
        const tags = genresOf(item);
        const genre = tags.length ? tags.reduce((sum, tag) => sum + (genres.get(tag) || 0) / maxGenre, 0) / tags.length : 0;
        const kind = (kinds.get(kindOf(item)) || 0) / maxKind;
        const year = yearOf(item), era = year ? (eras.get(Math.floor(year / 10)) || 0) / maxEra : 0;
        const quality = Math.max(0, ((ratingOf(item) || 5) - 5) / 5);
        const exploration = (hash(`${keyOf(item)}:${day}`) % 1000) / 1000;
        const score = confidence * (weights.genre * genre + weights.kind * kind + weights.era * era)
            + weights.quality * quality + weights.exploration * exploration;
        const strongest = tags.slice().sort((a, b) => (genres.get(b) || 0) - (genres.get(a) || 0))[0];
        const reason = confidence > 0 && genre > 0 ? `More ${strongest} from your watching`
            : confidence > 0 && kind > 0 ? `Based on your recent ${kindOf(item) === 'series' ? 'TV' : kindOf(item)} watching`
                : 'Highly rated picks to explore';
        return { item, tags, score, originalIndex, reason };
    });
    // Greedy reranking prevents one kind/genre taking the entire top five; no invented franchise identity.
    const picked = [], remaining = scored.slice(), kindCounts = new Map();
    while (remaining.length && picked.length < 24) {
        let winner = 0, best = -Infinity;
        remaining.forEach((row, index) => {
            const count = kindCounts.get(kindOf(row.item)) || 0;
            const overlap = picked.length ? Math.max(...picked.slice(-5).map((previous) => {
                const union = new Set([...row.tags, ...previous.tags]);
                return union.size ? row.tags.filter((tag) => previous.tags.includes(tag)).length / union.size : 0;
            })) : 0;
            const adjusted = row.score - weights.diversity * (count * 0.65 + overlap);
            if (adjusted > best) { winner = index; best = adjusted; }
        });
        const [next] = remaining.splice(winner, 1);
        picked.push(next);
        add(kindCounts, kindOf(next.item), 1);
    }
    picked.push(...remaining.sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex));
    return { items: picked.map(({ item, reason }) => ({ ...item, recommendationReason: reason })),
        personalized: mass > 0, signalCount: signals, suppressedCount: available.length - scored.length,
        weights, algorithm: 'local-content-profile-v1' };
}
module.exports = { rankRecommendations, DEFAULT_WEIGHTS, DEFAULT_POLICY, engagementOf, genresOf, weightsOf };
