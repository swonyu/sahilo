// Streamio Collections additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// The website interface is English; film names and search retain Unicode.
module.exports = Object.freeze({
    summary: (count) => `${count} collections · Films in release order`,
    searchLabel: 'Find a collection or film', searchPlaceholder: 'Search collections', sections: 'Collection sections',
    results: (count, search) => `${count} ${count === 1 ? 'collection' : 'collections'}${search ? ` matching “${search}”` : ''}`,
    noMatches: 'No matching collections', noDates: 'No recently verified upcoming dates', noSection: 'Nothing in this section yet',
    trySearch: 'Try a film title or browse all collections.', browse: 'Browse the full library of film series.',
    showAll: 'Show all collections', next: (title) => `Next: ${title}`, nextFilm: 'Next film',
    catchUp: 'Catch up before the next film', revisit: 'Revisit the films below in release order.',
    regionUnverified: 'Saudi release date not verified.', official: 'Official announcement ↗',
    checked: (date) => `Checked ${date} · Dates may change. No streaming availability implied.`,
});
