// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

// Historical engagement snapshot, not subscriber counts, worldwide share or
// current availability. Recheck the named source before changing these values.
const US_INTEREST_Q3_2026 = Object.freeze({
    'netflix': 19,
    'prime-video': 17,
    'disney-plus': 14,
    'apple-tv': 13,
    'hulu': 13,
    'hbo-max': 11,
    'peacock-premium': 4,
    'paramount-plus': 3,
    'starz': 1,
});
const RANKING_SOURCE = Object.freeze({
    publisher: 'MacTech',
    published: '2026-10-06',
    checked: '2026-11-10',
    periodStart: '2026-07-01',
    periodEnd: '2026-09-30',
    url: 'https://www.mactech.com/2026/10/06/justwatch-hulu-climbs-to-13-market-share-as-apple-tv-posts-strongest-annual-growth-justwatch-reports/',
    attributionUrl: 'https://www.justwatch.com/us/streaming-charts',
});
const normalizeOrder = (value) => value === 'az' ? 'az' : 'us-interest';
module.exports = { US_INTEREST_Q3_2026, RANKING_SOURCE, normalizeOrder };
