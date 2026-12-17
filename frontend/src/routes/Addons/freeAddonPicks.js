// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Optional free functions; some require private setup. Neither action installs an add-on or proves playback.
// Exact public endpoints checked 3 December 2026. These are suggestions, never automatic installations.
// Endpoint evidence does not establish playback, subtitle timing or age suitability.
const reviewedAddons = [
    {
        'id': 'com.linvo.cinemeta',
        'name': 'Cinemeta',
        'family': 'Cinemeta',
        'group': 'starter',
        'transportUrl': 'https://v3-cinemeta.strem.io/manifest.json',
        'description': 'Movie and series browsing and title information. Start with one copy; this source does not provide playback.',
        'resources': ['catalog', 'meta', 'addon_catalog'],
        'types': ['movie', 'series']
    },
    {
        'id': 'org.stremio.opensubtitlesv3',
        'name': 'OpenSubtitles v3',
        'family': 'OpenSubtitles',
        'group': 'starter',
        'transportUrl': 'https://opensubtitles-v3.strem.io/manifest.json',
        'description': 'Subtitles, including English and Arabic when available for the title. Language coverage and timing vary; a listed title may have neither language.',
        'resources': ['subtitles'],
        'types': ['movie', 'series']
    },
    {
        'id': 'org.stremio.watchhub',
        'name': 'WatchHub · Where to watch',
        'family': 'WatchHub',
        'group': 'optional',
        'transportUrl': 'https://watchhub.strem.io/manifest.json',
        'description': 'External provider offers, which may require a rental, purchase or subscription. Opens another service; no free in-app playback is promised. Availability varies by country.',
        'resources': ['stream'],
        'types': ['movie', 'series']
    },
    {
        'id': 'community.anime.kitsu',
        'name': 'Anime Kitsu',
        'family': 'Anime Kitsu',
        'group': 'optional',
        'transportUrl': 'https://anime-kitsu.strem.fun/manifest.json',
        'description': 'Anime catalogues and episode information; no playback sources. Some catalogues include mature titles. Seasons can appear as separate entries.',
        'resources': ['catalog', 'meta', 'subtitles'],
        'types': ['anime', 'movie', 'series']
    },
    {
        'id': 'com.linvo.stremiochannels',
        'name': 'YouTube channels',
        'family': 'YouTube',
        'group': 'optional',
        'personalOnly': true,
        'transportUrl': 'https://v3-channels.strem.io/manifest.json',
        'description': 'Optional channel browsing where supported. Video listings do not guarantee playback. Channel catalogues are excluded from the shared website setup.',
        'resources': ['catalog', 'meta'],
        'types': ['channel']
    }
];

// Keep earlier optional discoveries available without crowding the starting list.
const freeAddons = [
    {
        'name': 'MUBI Collections',
        'family': 'MUBI',
        'transportUrl': 'https://jjjulianleon.github.io/StremioMUBI/manifest.json',
        'description': 'Director and film collections. Catalogue only; no MUBI subscription or streams.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': '101Catalogs',
        'family': '101Catalogs',
        'transportUrl': 'https://api.101catalogs.xyz/t0-free/lists/0302Ay0F0GHF/manifest.json',
        'description': 'Chinese and Korean films, stand-up and Pixar shorts. Catalogue only; no streams.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Nuvio Anime & Kids',
        'family': 'Nuvio',
        'transportUrl': 'https://nuvio-anime.vercel.app/manifest.json',
        'description': 'Anime schedules and children’s discovery. Metadata only; no streams or complete schedule guarantee.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Marvel',
        'family': 'Marvel',
        'transportUrl': 'https://thespookiechaa.github.io/Marvel-Addon-for-Stremio/manifest.json',
        'description': 'Marvel chronology and animation collections. Catalogue only; no streams.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Xtra Academy Awards',
        'family': 'Xtra',
        'transportUrl': 'https://davecollections.github.io/nuvio-extra-catalogs/presets/academy/manifest.json',
        'description': 'Academy documentary and animation awards. Catalogue only; overlaps some existing film lists.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Xtra BAFTA Television',
        'family': 'Xtra',
        'transportUrl': 'https://davecollections.github.io/nuvio-extra-catalogs/presets/bafta-television/manifest.json',
        'description': 'BAFTA drama, factual and documentary television awards. Catalogue only; no streams.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'SubSense · English + Arabic',
        'family': 'SubSense',
        'transportUrl': 'https://subsense.nepiraw.com/%7B%22languages%22%3A%5B%22eng%22%2C%22ara%22%5D%2C%22maxSubtitles%22%3A10%7D/manifest.json',
        'description': 'English and Arabic subtitle fallback. Provider records request analytics for seven days; omitting a user ID does not disable logging.',
        'resources': ['subtitles'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Strelingo · English + Arabic',
        'family': 'Strelingo',
        'transportUrl': 'https://strelingo.pronouncetube.com/%7B%22mainLang%22%3A%22English%20%5Beng%5D%22%2C%22transLang%22%3A%22Arabic%20%5Bara%5D%22%2C%22subtitleFormat%22%3A%22srt%22%7D/manifest.json',
        'description': 'English and Arabic bilingual subtitles. Results and timing vary; bilingual output is not a translation guarantee.',
        'resources': ['subtitles'],
        'types': ['movie', 'series']
    },
    {
        'name': 'DC Universe',
        'family': 'DC Universe static',
        'transportUrl': 'https://kellogs12.github.io/marvel-dc-stremio/dc/manifest.json',
        'description': 'DC chronology and animation collections. Catalogue only; playback depends on your configured sources.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Star Wars Universe',
        'family': 'Star Wars Universe',
        'transportUrl': 'https://addon-star-wars-u9e3.onrender.com/manifest.json',
        'description': 'Star Wars eras and animated series. Catalogue only; playback depends on your configured sources.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Golden Catalogue World',
        'family': 'Golden Catalogue World',
        'transportUrl': 'https://nuvio-golden-catalogue-mocha.vercel.app/r/US/c/world/manifest.json',
        'description': 'Korean drama series and anime discovery. Metadata only; anime overlaps existing sources.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Horror',
        'family': 'Horror',
        'transportUrl': 'https://horror.debrid.in/manifest.json',
        'description': 'Asian horror, auteurs and subgenres. Catalogue only; a large bundle of 48 current rows. Review the selection before adding.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'ArabCinemeta',
        'family': 'ArabCinemeta',
        'transportUrl': 'https://arabcinemeta.osamayousry.com/manifest.json',
        'description': 'Arabic films and series with English row labels. Metadata only; country taxonomy is unverified.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Doc Vault',
        'family': 'Doc Vault',
        'transportUrl': 'https://2f680d7c8e22-doc-vault.baby-beamup.club/manifest.json',
        'description': 'Documentary films and series by topic and era. Catalogue only; maintenance and taxonomy remain less established.',
        'resources': ['catalog'],
        'types': ['movie', 'series']
    },
    {
        'name': 'SubPool · English only',
        'family': 'SubPool',
        'transportUrl': 'https://subpool-diavelin.vercel.app/languages=en&ui=en&max=10&gd=1&tdb=1/manifest.json',
        'description': 'English subtitle fallback only. Arabic is not included; subtitle availability and timing vary.',
        'resources': ['subtitles'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Kids Content',
        'family': 'Kids Content',
        'transportUrl': 'https://stremio-kids-addon.onrender.com/manifest.json',
        'description': 'Film and series catalogues filtered by US age ratings. No streams or parental controls; other content stays accessible. The free service can take about 30 seconds to wake.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    },
    {
        'name': 'Dual Subtitles',
        'family': 'Dual Subtitles',
        'setupUrl': 'https://stremio-dual-subtitles.vercel.app/',
        'description': 'Two-language subtitles from OpenSubtitles, with no account or API key. Language availability and timing vary; anonymous page and language analytics are documented.',
        'resources': ['subtitles'],
        'types': ['movie', 'series']
    },
    {
        'name': 'SubMaker · subtitles only',
        'family': 'SubMaker',
        'setupUrl': 'https://submaker.elfhosted.com/',
        'description': 'Choose No-Translation Mode with keyless subtitle sources. AI translation and providers needing your own keys are optional and may cost money.',
        'resources': ['subtitles'],
        'types': ['movie', 'series']
    },
    {
        'name': 'TMDB Discover+',
        'family': 'TMDB Discover+',
        'setupUrl': 'https://tmdb-discover-plus.elfhosted.com/',
        'description': 'Custom film and series catalogues; no streams. Requires your own TMDB developer key, free for noncommercial use with attribution. Keep your key and saved configuration private.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    },
    {
        'name': 'AIOMetadata',
        'family': 'AIOMetadata',
        'setupUrl': 'https://aiometadata.elfhosted.com/configure',
        'description': 'Free public catalogues and metadata with default provider keys supplied; no streams. Paid hosting, account connections and AI services are not required. Keep your saved configuration private.',
        'resources': ['catalog', 'meta'],
        'types': ['movie', 'series']
    }
];

module.exports = [...reviewedAddons, ...freeAddons];
