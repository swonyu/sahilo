// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Original decorative illustrations. Never identify these as a title's official cover.
const artworkCopy = require('../translations/artwork.en.json');
const illustrationFor = (title, type = 'book') => {
    const groups = {
        movie: ['cinema', 'desert', 'library'], series: ['cinema', 'library', 'desert'],
        anime: ['anime-train', 'manga-sun'], manga: ['manga-sun', 'anime-train'],
        'science-fiction': ['desert', 'library'], book: ['botanical', 'desert', 'library'],
    };
    const choices = Object.hasOwn(groups, type) ? groups[type] : groups.book;
    let hash = 0;
    for (const character of String(title || '').normalize('NFKC').toLowerCase().trim()) hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
    return `/books-assets/illustrations/${choices[hash % choices.length]}.webp`;
};
module.exports = { illustrationFor, artworkCopy };
