// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// IMDb IDs, titles and release years checked via https://v3-cinemeta.strem.io/meta/movie/{id}.json.
// Marvel order: https://www.disneyplus.com/explore/articles/marvel-movies-in-order
// Infinity Saga boundary: https://www.marvel.com/articles/culture-lifestyle/kevin-feige-story-of-marvel-studios-making-of-marvel-cinematic-universe
// Back to the Future trilogy: https://www.backtothefuture.com/

const collection = (id, title, scope, films, phases = []) => Object.freeze({
    id, title, scope,
    films: Object.freeze(films.map(([id, title, year]) => Object.freeze({ id, title, year }))),
    phases: Object.freeze(phases.map(([start, title]) => Object.freeze({ start, title }))),
});

const additions = require('./collectionCatalogue');

const COLLECTIONS = Object.freeze([
    collection('the-lord-of-the-rings', 'The Lord of the Rings', 'Peter Jackson’s original Middle-earth trilogy.', [
        ['tt0120737', 'The Lord of the Rings: The Fellowship of the Ring', 2001],
        ['tt0167261', 'The Lord of the Rings: The Two Towers', 2002],
        ['tt0167260', 'The Lord of the Rings: The Return of the King', 2003],
    ]),
    collection('the-hobbit', 'The Hobbit', 'Peter Jackson’s three films about Bilbo’s journey.', [
        ['tt0903624', 'The Hobbit: An Unexpected Journey', 2012],
        ['tt1170358', 'The Hobbit: The Desolation of Smaug', 2013],
        ['tt2310332', 'The Hobbit: The Battle of the Five Armies', 2014],
    ]),
    collection('marvel-infinity-saga', 'Marvel: Infinity Saga', 'The first three MCU phases, from Iron Man through Spider-Man: Far From Home.', [
        ['tt0371746', 'Iron Man', 2008],
        ['tt0800080', 'The Incredible Hulk', 2008],
        ['tt1228705', 'Iron Man 2', 2010],
        ['tt0800369', 'Thor', 2011],
        ['tt0458339', 'Captain America: The First Avenger', 2011],
        ['tt0848228', 'The Avengers', 2012],
        ['tt1300854', 'Iron Man 3', 2013],
        ['tt1981115', 'Thor: The Dark World', 2013],
        ['tt1843866', 'Captain America: The Winter Soldier', 2014],
        ['tt2015381', 'Guardians of the Galaxy', 2014],
        ['tt2395427', 'Avengers: Age of Ultron', 2015],
        ['tt0478970', 'Ant-Man', 2015],
        ['tt3498820', 'Captain America: Civil War', 2016],
        ['tt1211837', 'Doctor Strange', 2016],
        ['tt3896198', 'Guardians of the Galaxy Vol. 2', 2017],
        ['tt2250912', 'Spider-Man: Homecoming', 2017],
        ['tt3501632', 'Thor: Ragnarok', 2017],
        ['tt1825683', 'Black Panther', 2018],
        ['tt4154756', 'Avengers: Infinity War', 2018],
        ['tt5095030', 'Ant-Man and the Wasp', 2018],
        ['tt4154664', 'Captain Marvel', 2019],
        ['tt4154796', 'Avengers: Endgame', 2019],
        ['tt6320628', 'Spider-Man: Far From Home', 2019],
    ], [[0, 'Phase One'], [6, 'Phase Two'], [12, 'Phase Three']]),
    collection('harry-potter', 'Harry Potter', 'The eight films of the main Harry Potter story.', [
        ['tt0241527', 'Harry Potter and the Sorcerer’s Stone', 2001],
        ['tt0295297', 'Harry Potter and the Chamber of Secrets', 2002],
        ['tt0304141', 'Harry Potter and the Prisoner of Azkaban', 2004],
        ['tt0330373', 'Harry Potter and the Goblet of Fire', 2005],
        ['tt0373889', 'Harry Potter and the Order of the Phoenix', 2007],
        ['tt0417741', 'Harry Potter and the Half-Blood Prince', 2009],
        ['tt0926084', 'Harry Potter and the Deathly Hallows: Part 1', 2010],
        ['tt1201607', 'Harry Potter and the Deathly Hallows: Part 2', 2011],
    ]),
    collection('the-dark-knight', 'The Dark Knight', 'Christopher Nolan’s Batman trilogy.', [
        ['tt0372784', 'Batman Begins', 2005],
        ['tt0468569', 'The Dark Knight', 2008],
        ['tt1345836', 'The Dark Knight Rises', 2012],
    ]),
    collection('back-to-the-future', 'Back to the Future', 'Marty and Doc’s original time travel trilogy.', [
        ['tt0088763', 'Back to the Future', 1985],
        ['tt0096874', 'Back to the Future Part II', 1989],
        ['tt0099088', 'Back to the Future Part III', 1990],
    ]),
    ...additions.map((entry) => collection(...entry)),
]);

const FILM_IDS = Object.freeze(COLLECTIONS.flatMap(({ films }) => films.map(({ id }) => id)));
const filmIds = new Set(FILM_IDS);
const collectionById = new Map(COLLECTIONS.map((item) => [item.id, item]));
const getCollection = (id) => collectionById.get(id) || null;
const isCollectionFilm = (id) => filmIds.has(id);
const getMovieHref = (id) => isCollectionFilm(id) ? `/metadetails/movie/${id}` : null;
const getMovieArt = (id, backdrop = false) => isCollectionFilm(id)
    ? `https://images.metahub.space/${backdrop ? 'background/medium' : 'poster/small'}/${id}/img` : null;

const getServicesView = (query) => {
    if (query.get('view') !== 'collections') return { isCollections: false, collection: null, missing: false };
    const selected = getCollection(query.get('collection'));
    return { isCollections: true, collection: selected, missing: query.has('collection') && !selected };
};

const getServicesHref = (query, isCollections, collectionId) => {
    const next = new URLSearchParams(query);
    if (isCollections) next.set('view', 'collections');
    else next.delete('view');
    if (isCollections && getCollection(collectionId)) next.set('collection', collectionId);
    else next.delete('collection');
    const search = next.toString();
    return search ? `/services?${search}` : '/services';
};

module.exports = { COLLECTIONS, FILM_IDS, getCollection, isCollectionFilm, getMovieHref, getMovieArt, getServicesView, getServicesHref };
