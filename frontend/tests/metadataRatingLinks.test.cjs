const test = require('node:test');
const assert = require('node:assert/strict');
const { loadActualModule, nodes } = require('./helpers/actualModuleHarness.cjs');
const CONSTANTS = require('../src/common/CONSTANTS.js');
const routesRegexp = require('../src/common/routesRegexp.js');

// Execute the actual metadata hook and Facts renderer. Only React and the leaf
// Button/Icon boundary are controlled; no provider, network or account is used.
const React = {
    useMemo: factory => factory(),
    Fragment: Symbol('Fragment'),
    createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
};
const Button = Symbol('Button');
const Icon = Symbol('Icon');
const useMetaLinks = loadActualModule('common/useMetaLinks.ts', {
    react: React,
    'stremio/common/CONSTANTS': CONSTANTS,
    'stremio/common/routesRegexp': routesRegexp,
}, { URL }).default;
const Facts = loadActualModule('components/MetaPreview/Facts.tsx', {
    react: React,
    'react-i18next': { useTranslation: () => ({ t: (key, options) => options?.defaultValue ?? key }) },
    'stremio/components/Button': Button,
    '@stremio/stremio-icons/react': Icon,
}).default;
const rating = (url, name = '8.4') => Object.freeze({ category: 'imdb', name, url });
const textOf = tree => Array.isArray(tree) ? tree.map(textOf).join('')
    : tree && typeof tree === 'object' ? textOf(tree.children)
        : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';
function readRating(url) {
    const links = Object.freeze([rating(url)]);
    const metadata = useMetaLinks(links);
    return { metadata, tree: Facts({ items: [], imdb: metadata.imdb }), links };
}
function assertPlainRating(url) {
    const { metadata, tree } = readRating(url);
    assert.equal(metadata.imdb?.label, '8.4', 'The supplied score stays readable');
    assert.equal(metadata.imdb?.href, undefined, 'Invalid title namespace cannot become an IMDb link');
    assert.match(textOf(tree), /Rating: 8\.4/);
    assert.equal(nodes(tree).filter(node => node.type === Button || node.type === Icon
        || node.attrs?.href || node.attrs?.role === 'button' || node.attrs?.tabIndex >= 0).length, 0,
    'Unverified score is noninteractive and has no IMDb branding');
}

test('Kitsu detail score stays readable without an invented IMDb destination', () => {
    const metadata = Object.freeze({ id: 'kitsu:7442', videoId: 'tt2560140:1:25',
        links: Object.freeze([rating('https://imdb.com/title/kitsu%3A7442')]) });
    const before = JSON.stringify(metadata);
    const result = useMetaLinks(metadata.links);
    assertPlainRating('https://imdb.com/title/kitsu%3A7442');
    assert.equal(result.imdb?.label, '8.4');
    assert.equal(JSON.stringify(metadata), before, 'Content and episode identities are not rewritten');
});

test('other provider namespaces and plain numeric IDs are not IMDb title IDs', () => {
    for (const id of ['tmdb%3A1399', 'mal%3A16498', 'anidb%3A9541', '7442', 'kitsu:7442']) {
        assertPlainRating('https://imdb.com/title/' + id);
    }
});

test('explicit valid IMDb title links remain usable with their supplied score', () => {
    for (const url of [
        'https://imdb.com/title/tt0944947',
        'https://www.imdb.com/title/tt2560140/',
        'http://imdb.com/title/tt0903747/?ref_=fixture#rating',
        'https://IMDB.COM/title/tt12345678',
    ]) {
        const { metadata, tree } = readRating(url);
        assert.equal(metadata.imdb?.href, url);
        const button = nodes(tree).find(node => node.type === Button);
        assert.ok(button);
        assert.equal(button.attrs.href, url);
        assert.equal(button.attrs.target, '_blank');
        assert.equal(nodes(tree).filter(node => node.type === Icon).length, 1);
        assert.equal(textOf(tree), '8.4');
    }
});

test('non-title URLs, lookalike hosts and non-HTTP schemes cannot become rating links', () => {
    for (const url of [
        'https://imdb.com/title/tt123abc',
        'https://imdb.com/title/tt123/episodes',
        'https://imdb.com/title/%74%741234567',
        'https://imdb.com/name/nm1234567',
        'https://imdb.com.evil.invalid/title/tt1234567',
        'javascript://imdb.com/title/tt1234567',
        'ftp://imdb.com/title/tt1234567',
        'https://other.invalid@imdb.com/title/tt1234567',
        'https://imdb.com:8443/title/tt1234567',
        'not a URL',
    ]) assertPlainRating(url);
});

test('an explicit valid IMDb title link wins over a synthesized provider-ID link in either order', () => {
    const valid = rating('https://imdb.com/title/tt2560140/', '9.1');
    const invalid = rating('https://imdb.com/title/kitsu%3A7442', '8.4');
    for (const links of [[valid, invalid], [invalid, valid]]) {
        const result = useMetaLinks(Object.freeze(links));
        assert.equal(result.imdb?.href, valid.url);
        assert.equal(result.imdb?.label, valid.name);
    }
});

test('unrelated metadata links keep their existing routing and share behavior', () => {
    const result = useMetaLinks([
        { category: 'Genres', name: 'Drama', url: 'stremio:///discover/example/series/top?genre=Drama' },
        { category: 'Site', name: 'Provider', url: 'https://provider.invalid/title/kitsu%3A7442' },
        { category: 'Writers', name: 'Writer', url: 'https://provider.invalid/person/1' },
        { category: 'share', name: 'Share', url: 'https://share.invalid/kitsu%3A7442' },
    ]);
    assert.equal(result.imdb, null);
    assert.equal(result.share.href, 'https://share.invalid/kitsu%3A7442');
    assert.equal(result.groups.length, 2);
    assert.equal(result.groups[0].links[0].href, '#/discover/example/series/top?genre=Drama');
    assert.equal(result.groups[1].links[0].href,
        'https://www.stremio.com/warning#' + encodeURIComponent('https://provider.invalid/title/kitsu%3A7442'));
});

test('cast search decodes the query once without rewriting other metadata targets', () => {
    for (const [query, expected] of [["Judith O&apos;Dea", "Judith O'Dea"], ['Nested &amp;apos;', 'Nested &apos;'],
        ['Say &quot;Hello&quot; &amp; &lt;tag&gt;', 'Say "Hello" & <tag>']]) {
        const url = `stremio:///search?source=a&search=${encodeURIComponent(query)}&source=b&other=%26amp%3B`;
        const link = useMetaLinks([{ category: 'Cast', name: query, url }]).groups[0].links[0];
        const target = new URL(link.href.slice(1), 'https://fixture.invalid');
        assert.equal(target.pathname, '/search');
        assert.equal(target.searchParams.get('search'), expected);
        assert.deepEqual(target.searchParams.getAll('source'), ['a', 'b']);
        assert.equal(target.searchParams.get('other'), '&amp;');
        assert.equal(link.label, expected);
    }
    for (const path of ['/search?search=Judith%20O%27Dea&source=a', '/search?source=a',
        '/search?search=Unknown%20%26nbsp%3B', '/discover/example/series/top?genre=O%26apos%3BDea']) {
        const link = useMetaLinks([{ category: 'Cast', name: 'O&apos;Dea', url: `stremio://${path}` }]).groups[0].links[0];
        assert.equal(link.href, '#' + path, 'Unchanged searches and other allowed routes retain exact URLs');
    }
    const url = 'https://provider.invalid/search?search=Judith%20O%26apos%3BDea';
    const result = useMetaLinks([{ category: 'Cast', name: 'Judith O&apos;Dea', url }]);
    assert.equal(result.groups[0].links[0].href, 'https://www.stremio.com/warning#' + encodeURIComponent(url));
});

test('named XML entities in metadata labels decode once and stay inert text', () => {
    const odeaUrl = 'https://provider.invalid/person/O&apos;Dea';
    const genreUrl = 'stremio:///discover/example/series/top?genre=Drama';
    const htmlUrl = 'https://provider.invalid/person/html';
    const imdbUrl = 'https://imdb.com/title/tt0063350';
    const result = useMetaLinks([
        { category: 'Cast', name: 'Judith O&apos;Dea', url: odeaUrl },
        { category: 'Cast', name: 'Say &quot;Hello&quot; &amp; &lt;tag&gt;', url: 'https://provider.invalid/person/hello' },
        { category: 'Cast', name: 'Already O\'Dea', url: 'https://provider.invalid/person/plain' },
        { category: 'Cast', name: 'Unknown &nbsp; &#39; &AMP;', url: 'https://provider.invalid/person/unknown' },
        { category: 'Cast', name: 'Nested &amp;apos; &amp;amp; &amp;lt;', url: 'https://provider.invalid/person/nested' },
        { category: 'Cast', name: '&lt;img src=x onerror=alert(1)&gt;', url: htmlUrl },
        { category: 'Cast', name: 'Broken &amp', url: 'https://provider.invalid/person/broken' },
        { category: 'Cast', name: null, url: 'https://provider.invalid/person/missing' },
        { category: 'Cast', url: 'https://provider.invalid/person/absent' },
        { category: 'Cast', name: { raw: true }, url: 'https://provider.invalid/person/object' },
        { category: 'Genres', name: 'Drama', url: genreUrl },
        { category: 'Cast &amp; Crew', name: 'Plain', url: 'https://provider.invalid/person/crew' },
        { category: 'Writers', name: 'Writer &amp; Co', url: 'https://provider.invalid/person/writer' },
        { category: 'share', name: 'Share &amp; copy', url: 'https://share.invalid/kitsu%3A7442' },
        { category: 'imdb', name: '&lt;b&gt;8.4&lt;/b&gt;', url: imdbUrl },
    ]);
    const cast = result.groups.find((group) => group.category === 'Cast');
    assert.ok(cast);
    assert.deepEqual(Array.from(cast.links, (link) => link.label), [
        "Judith O'Dea",
        'Say "Hello" & <tag>',
        "Already O'Dea",
        'Unknown &nbsp; &#39; &AMP;',
        'Nested &apos; &amp; &lt;',
        '<img src=x onerror=alert(1)>',
        'Broken &amp',
        '',
        '',
        '',
    ]);
    assert.equal(cast.links[0].href, 'https://www.stremio.com/warning#' + encodeURIComponent(odeaUrl));
    assert.equal(cast.links[5].href, 'https://www.stremio.com/warning#' + encodeURIComponent(htmlUrl));
    const genres = result.groups.find((group) => group.category === 'Genres');
    assert.equal(genres.links[0].label, 'Drama');
    assert.equal(genres.links[0].href, '#/discover/example/series/top?genre=Drama');
    assert.equal(result.groups.map((group) => group.category).join('|'), 'Cast|Genres|Cast &amp; Crew');
    assert.equal(result.share.label, 'Share & copy');
    assert.equal(result.share.href, 'https://share.invalid/kitsu%3A7442');
    assert.equal(result.imdb.href, imdbUrl);
    assert.equal(result.imdb.label, '<b>8.4</b>');
    const facts = Facts({ items: [], imdb: result.imdb });
    const factsButton = nodes(facts).find((node) => node.type === Button);
    assert.equal(factsButton.attrs.href, imdbUrl);
    assert.equal(factsButton.attrs.title, '<b>8.4</b>');
    assert.equal(textOf(factsButton), '<b>8.4</b>');
    assert.equal(nodes(facts).some((node) => node.type === 'b' || node.type === 'script' || node.type === 'img'), false);
    const translate = () => ({ stringWithPrefix: (value) => value });
    const translations = { useTranslation: () => ({ t: (key) => key }) };
    const consumers = [
        loadActualModule('components/MetaPreview/Links.tsx', {
            react: React,
            'react-i18next': translations,
            'stremio/components/Button': Button,
            'stremio/common/useTranslate': translate,
        }).default,
        loadActualModule('routes/Details/Hero/Links.tsx', {
            react: React,
            'react-i18next': translations,
            'stremio/components/Button': Button,
            'stremio/common': { useTranslate: translate },
        }).default,
    ];
    for (const Links of consumers) {
        const tree = Links({ groups: result.groups });
        assert.match(textOf(tree), /Judith O'Dea/);
        assert.match(textOf(tree), /Say "Hello" & <tag>/);
        assert.match(textOf(tree), /<img src=x onerror=alert\(1\)>/);
        assert.match(textOf(tree), /CAST &AMP; CREW/);
        assert.equal(textOf(tree).includes('O&apos;Dea'), false);
        assert.equal(textOf(tree).includes('&quot;'), false);
        const htmlButton = nodes(tree).find((node) => node.type === Button && node.attrs.title === '<img src=x onerror=alert(1)>');
        assert.ok(htmlButton);
        assert.equal(textOf(htmlButton), '<img src=x onerror=alert(1)>');
        assert.equal(htmlButton.attrs.href, 'https://www.stremio.com/warning#' + encodeURIComponent(htmlUrl));
        const genreButton = nodes(tree).find((node) => node.type === Button && node.attrs.title === 'Drama');
        assert.equal(genreButton.attrs.href, '#/discover/example/series/top?genre=Drama');
        assert.equal(nodes(tree).some((node) => node.type === 'img' || node.type === 'script' || node.type === 'b'), false);
    }
});
