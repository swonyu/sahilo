// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Curated reference metadata, reviewed 28 November 2026. No playback or reading rights implied.
const REVIEWED = '2026-11-28';
const sources = {
    viz: { label: 'VIZ chapter / volume index', kind: 'Publisher', url: 'https://www.viz.com/shonenjump/chapters/chainsaw-man?locale=en' },
    csm: { label: 'r/csmanime episode comparison', kind: 'Community mapping', url: 'https://www.reddit.com/r/csmanime/comments/zxgj3e/the_i_have_finished_the_anime_which_manga_chapter/' },
    mugen: { label: 'Aniplex: Mugen Train TV introduction', kind: 'Official anime site', url: 'https://demonslayer-anime.com/mugentrainarc/intro/' },
    demonEpisodes: { label: 'Demon Slayer episode list', kind: 'Reference catalogue', url: 'https://en.wikipedia.org/wiki/List_of_Demon_Slayer%3A_Kimetsu_no_Yaiba_episodes' },
    entertainment: { label: 'Aniplex: Entertainment District episodes', kind: 'Official anime site', url: 'https://demonslayer-anime.com/eda/story/' },
    swordsmith: { label: 'Aniplex: Swordsmith Village episodes', kind: 'Official anime site', url: 'https://demonslayer-anime.com/sva/story/' },
    hashira: { label: 'Aniplex: Hashira Training episodes', kind: 'Official anime site', url: 'https://demonslayer-anime.com/hta/story/' },
    starWars: { label: 'Lucasfilm viewing guide', kind: 'Studio', url: 'https://www.starwars.com/news/star-wars-movies-and-series-guide' },
    skywalker: { label: 'Lucasfilm: nine-film Skywalker marathon', kind: 'Studio', url: 'https://www.starwars.com/news/skywalker-saga-marathon' },
    blade: { label: 'Ridley Scott on The Final Cut', kind: 'Creator interview', url: 'https://editorial.rottentomatoes.com/article/ridley-scott-on-blade-runner-the-final-cut-the-rt-interview/' },
    bladeBfi: { label: 'BFI: Blade Runner', kind: 'Film institute', url: 'https://www.bfi.org.uk/features/blade-runner' },
    alien: { label: '20th Century Studios: Alien', kind: 'Studio', url: 'https://www.20thcenturystudios.com/movies/alien' },
    aliens: { label: 'BFI: where to begin with James Cameron', kind: 'Film institute', url: 'https://www.bfi.org.uk/features/where-begin-with-james-cameron' },
    goodPlace: { label: 'NBC: The Good Place complete series', kind: 'Broadcaster', url: 'https://www.nbc.com/nbc-insider/how-to-watch-the-good-place' },
    firefly: { label: 'SYFY: Firefly and Serenity', kind: 'Broadcaster editorial', url: 'https://www.syfy.com/syfy-wire/serenity-firefly-movie-reaction-this-week-in-genre-history' },
    credits: { label: 'TIME: Marvel post-credits guide', kind: 'Editorial reference', url: 'https://time.com/5516692/marvel-post-credit-scenes-breakdown/' },
};

const chainsawRanges = [[1, 1], [2, 4], [5, 8], [9, 11], [12, 15], [15, 18], [18, 21], [22, 25], [26, 28], [29, 31], [32, 35], [35, 38]];
const chainsawVolumes = [[1, 7], [8, 16], [17, 25], [26, 34], [35, 43], [44, 52], [53, 61], [62, 70], [71, 79], [80, 88], [89, 97]];
const demonArcs = [
    { id: 'resolve', title: 'Unwavering Resolve', count: 26, start: 1, season: 1, offset: 0, arcSeason: 1, source: 'demonEpisodes' },
    { id: 'mugen', title: 'Mugen Train', count: 7, start: 27, season: 2, offset: 0, arcSeason: 2, source: 'mugen' },
    { id: 'entertainment', title: 'Entertainment District', count: 11, start: 34, season: 2, offset: 7, arcSeason: 3, source: 'entertainment' },
    { id: 'swordsmith', title: 'Swordsmith Village', count: 11, start: 45, season: 3, offset: 0, arcSeason: 4, source: 'swordsmith' },
    { id: 'hashira', title: 'Hashira Training', count: 8, start: 56, season: 4, offset: 0, arcSeason: 5, source: 'hashira' },
];
const saga = [
    { id: 'iv', title: 'A New Hope', year: 1977, episode: 'IV' },
    { id: 'v', title: 'The Empire Strikes Back', year: 1980, episode: 'V' },
    { id: 'vi', title: 'Return of the Jedi', year: 1983, episode: 'VI' },
    { id: 'i', title: 'The Phantom Menace', year: 1999, episode: 'I' },
    { id: 'ii', title: 'Attack of the Clones', year: 2002, episode: 'II' },
    { id: 'iii', title: 'Revenge of the Sith', year: 2005, episode: 'III' },
    { id: 'vii', title: 'The Force Awakens', year: 2015, episode: 'VII' },
    { id: 'viii', title: 'The Last Jedi', year: 2017, episode: 'VIII' },
    { id: 'ix', title: 'The Rise of Skywalker', year: 2019, episode: 'IX' },
];
const guides = [
    { id: 'chainsaw', title: 'Chainsaw Man', category: 'anime', accent: 'ember', monogram: 'CM', subtitle: 'From screen to page',
        aliases: ['Chainsaw Man (2022)', 'チェンソーマン'], ids: ['tt13616990'],
        summary: 'Find your place after any episode of the 2022 TV season, then choose the right English print volume.',
        tags: ['12 episode bridges', '11 print volumes'], sources: ['viz', 'csm'],
        stopping: [{ title: 'Finish episode 12 for a TV-season break', note: 'Editorial suggestion: the 2022 season is a useful stopping boundary, but it does not conclude the manga. Resume at chapter 38 to retain the unadapted closing pages.', source: 'csm' }],
    },
    { id: 'demon', title: 'Demon Slayer', category: 'anime', accent: 'mint', monogram: 'DS', subtitle: 'One story, several numbering systems',
        aliases: ['Demon Slayer: Kimetsu no Yaiba', 'Kimetsu no Yaiba', '鬼滅の刃'], ids: ['tt9335498'],
        summary: 'Translate TV numbering through Hashira Training, separate films and specials, and build a manga-focused viewing plan.',
        tags: ['63 TV episodes', 'Story-mode queue'], sources: ['demonEpisodes', 'mugen', 'entertainment', 'swordsmith', 'hashira'],
        stopping: [{ title: 'Mugen Train: finish TV episode 7', note: 'Editorial suggestion: keep this seven-episode arc together. The film and TV arc retell the same core story; the TV version adds material.', source: 'mugen' }],
    },
    { id: 'starwars', title: 'Star Wars', category: 'saga', accent: 'gold', monogram: 'SW', subtitle: 'The Skywalker Saga',
        aliases: ['The Skywalker Saga', ...saga.map((film) => film.title), ...saga.map((film) => `Star Wars: Episode ${film.episode} - ${film.title}`)],
        ids: ['tt0076759', 'tt0080684', 'tt0086190', 'tt0120915', 'tt0121765', 'tt0121766', 'tt2488496', 'tt2527336', 'tt2527338'],
        summary: 'Two routes through the nine episodic films. Choose the original release experience or follow the timeline.',
        tags: ['Release & story order', '9-film route'], sources: ['starWars', 'skywalker'],
        routes: [{ id: 'release', title: 'Release order', note: 'Editorial first-watch pick: meet the galaxy in the order audiences did.', steps: saga },
            { id: 'story', title: 'Story order', note: 'Follow Episodes I–IX. This route covers the Skywalker Saga, not every Star Wars title.', steps: ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix'].map((id) => saga.find((film) => film.id === id)) }],
        stopping: [{ title: 'One trilogy at a time', note: 'Editorial suggestion: finish III, VI or IX for a trilogy boundary. Avoid using the middle film of a trilogy as a planned long break.', source: 'skywalker' }],
    },
    { id: 'blade', title: 'Blade Runner', category: 'film', accent: 'violet', monogram: 'BR', subtitle: 'Choose your cut',
        aliases: ['Blade Runner (1982)', 'Blade Runner: The Final Cut'], ids: ['tt0083658'],
        summary: 'The 1982 US theatrical version and the 2007 Final Cut tell the story differently. Compare them without revealing the ending.',
        tags: ['2 cuts compared', 'Creator interview'], sources: ['blade', 'bladeBfi'],
        cuts: [
            { id: 'theatrical', name: 'US theatrical · 1982', voice: 'Deckard voice-over narration', treatment: 'Original US release presentation', extra: 'Includes a different closing sequence.', note: 'Useful for exploring the original release. The international theatrical version is a separate cut.' },
            { id: 'final', name: 'The Final Cut · 2007', voice: 'No Deckard voice-over narration', treatment: 'Ridley Scott’s later revision', extra: 'Removes the theatrical closing sequence.', note: 'Editorial first-watch pick. The 1992 Director’s Cut is another version; do not identify it by runtime alone.' },
        ],
    },
    { id: 'alien', title: 'Alien', category: 'film', accent: 'mint', monogram: 'A', subtitle: 'Make it a double feature',
        aliases: ['Alien (1979)', 'Aliens', 'Aliens (1986)'], ids: ['tt0078748', 'tt0090605'],
        summary: 'A two-film night that follows one story across two distinct filmmaking styles.',
        tags: ['Horror → action', 'A curated pairing'], sources: ['alien', 'aliens'],
        pair: { title: 'Alien → Aliens', reason: 'Editorial pairing: begin with Ridley Scott’s contained horror, then James Cameron’s larger-scale action sequel. Watch in this order for the story to carry across.',
            films: [{ id: 'alien', title: 'Alien', year: 1979 }, { id: 'aliens', title: 'Aliens', year: 1986 }],
            note: 'Runtime depends on the selected editions. Allow a break between films; no combined duration is estimated.' },
    },
    { id: 'goodplace', title: 'The Good Place', category: 'series', accent: 'gold', monogram: 'GP', subtitle: 'An ending you can plan for',
        aliases: ['The Good Place (2016)'], ids: ['tt4955642'],
        summary: 'A completed four-season series, with a two-part finale to keep together.',
        tags: ['Concluded', 'Two-part finale'], sources: ['goodPlace'],
        ending: { label: 'Concluded · series finale aired', note: 'NBC records four seasons and the two-part finale “Whenever You’re Ready”, aired January 30, 2020. This is a concluded run, not an unresolved cancellation notice.' },
        stopping: [{ title: 'Keep “Whenever You’re Ready” together', note: 'Editorial suggestion: reserve one sitting for both parts of the finale. Providers may combine the parts into one entry; use the title rather than assuming an episode count.', source: 'goodPlace' }],
    },
    { id: 'firefly', title: 'Firefly', category: 'series', accent: 'ember', monogram: 'FF', subtitle: 'A cancelled show, a later farewell',
        aliases: ['Firefly (2002)', 'Serenity', 'Serenity (2005)'], ids: ['tt0303461', 'tt0379786'],
        summary: 'Know the difference between the cancelled TV run and the later continuation film.',
        tags: ['TV run cancelled', 'Film continuation'], sources: ['firefly'],
        ending: { label: 'Original TV run cancelled · film follows', note: 'Firefly ended after one season. Serenity (2005) later continued the story and provided a more complete farewell. This describes the original run, not the status of any future revival.' },
        routes: [{ id: 'continuation', title: 'Series → film', note: 'Watch the original series before the continuation film.', steps: [{ id: 'show', title: 'Firefly', year: 2002 }, { id: 'film', title: 'Serenity', year: 2005 }] }],
        stopping: [{ title: 'Make room for Serenity after the series', note: 'Editorial suggestion: the TV ending alone is not the full continuation. Treat the film as a separate final sitting.', source: 'firefly' }],
    },
    { id: 'ironman', title: 'Iron Man', category: 'film', accent: 'ember', monogram: 'IM', subtitle: 'Stay through the credits',
        aliases: ['Iron Man (2008)'], ids: ['tt0371746'],
        summary: 'A spoiler-light credit-scene check for the original theatrical release.',
        tags: ['Post-credits scene', 'Cut-aware information'], sources: ['credits'],
        credits: { cut: 'theatrical-2008', label: 'Original theatrical release · 2008', presence: 'One scene after the credits',
            note: 'Stay through the end credits. No timestamp has been verified for your file or release.',
            spoiler: 'Nick Fury visits Tony Stark to introduce the Avengers Initiative.', timestamp: null, source: 'credits' },
    },
];

// Exact title/IMDb responses checked against the existing Cinemeta provider on 2026-11-28.
// A franchise guide uses its first featured title's poster, not a claimed franchise-wide edition.
for (const guide of guides) {
    guide.artwork = {
        src: `https://images.metahub.space/poster/small/${guide.ids[0]}/img`,
        source: `https://v3-cinemeta.strem.io/meta/${['anime', 'series'].includes(guide.category) ? 'series' : 'movie'}/${guide.ids[0]}.json`,
        label: guide.id === 'starwars' ? 'Featured poster: A New Hope (1977)' : `Catalogue poster: ${guide.title}`,
    };
}

module.exports = { REVIEWED, sources, guides, chainsawRanges, chainsawVolumes, demonArcs };
