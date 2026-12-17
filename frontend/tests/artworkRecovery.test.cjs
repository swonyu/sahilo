const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the real Image, card and detail components with controlled React hook
// commits and image error events. Network, CSS layout and native decoding are not
// simulated here; the emitted application still needs browser acceptance.
const sourceRoot = path.resolve(__dirname, '../src');
function fixture({ hideSpoilers = true } = {}) {
    let stateSlots = [], cursor = 0;
    const empty = () => {};
    const React = {
        Fragment: Symbol('Fragment'),
        createElement: (type, props, ...children) => ({ type, key: props?.key ?? null, props: { ...props, children } }),
        memo: (component) => component,
        useCallback: (callback) => callback,
        useMemo: (factory) => factory(),
        useRef: (current) => ({ current }),
        useId: () => 'artwork-fixture-id',
        useState(value) {
            const index = cursor++, slots = stateSlots;
            const slot = slots[index] ??= { value: typeof value === 'function' ? value() : value };
            return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
        },
        useEffect: empty, useLayoutEffect: empty,
    };
    const styles = new Proxy({}, { get: (_, key) => String(key) });
    const styleModule = new Proxy({ __esModule: true, default: styles }, { get: (target, key) => key in target ? target[key] : String(key) });
    const Icon = Symbol('Icon'), Button = Symbol('Button'), Popup = Symbol('Popup');
    const modules = new Map();
    const dependencies = {
        react: React,
        'react-i18next': { useTranslation: () => ({ t: (key, options) => options?.defaultValue ?? key, i18n: { language: 'en' } }) },
        'react-aria/useHover': { useHover: () => ({ hoverProps: {}, isHovered: false }) },
        'filter-invalid-dom-props': { default: (props) => props },
        'stremio-router': { useNavigateWithOrigin: () => ({ navigateWithOrigin: empty }) },
        '@stremio/stremio-icons/react': { __esModule: true, default: Icon },
        'stremio/common/CONSTANTS': { ICON_FOR_TYPE: new Map([['movie', 'movie'], ['series', 'tv'], ['anime', 'anime'], ['other', 'other']]) },
        'stremio/common/useBinaryState': () => [false, empty, empty],
        'stremio/common/getMetaDetailsHref': { __esModule: true, default: () => '/details' },
        'stremio/common': { useProfile: () => ({ settings: { hideSpoilers } }), useMediaQuery: () => false,
            CONSTANTS: { ICON_FOR_TYPE: new Map([['movie', 'movie'], ['series', 'tv'], ['anime', 'anime'], ['other', 'other']]) } },
        'stremio/common/useMetaLinks': { __esModule: true, default: () => ({ groups: [], imdb: null }) },
        'stremio/common/getReleaseYear': { __esModule: true, default: () => null },
        'stremio/common/interfaceScale': { getInterfaceRect: empty },
        'stremio/components/Button': { __esModule: true, default: Button },
        'stremio/components/Popup': { __esModule: true, default: Popup },
    };
    function load(relative) {
        if (modules.has(relative)) return modules.get(relative);
        const filename = path.join(sourceRoot, relative);
        const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: relative.endsWith('.js') ? relative + 'x' : relative, reportDiagnostics: true,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
        });
        assert.equal(result.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
        const module = { exports: {} };
        vm.runInNewContext(result.outputText, {
            module, exports: module.exports,
            require(name) {
                if (name.endsWith('/artworkFallback')) return require('../src/common/artworkFallback');
                if (name === 'stremio/components/Image') return { __esModule: true, default: load('components/Image/Image.tsx').default };
                if (name === 'stremio/components') return { Button, Image: load('components/Image/Image.tsx').default };
                if (name === './getMetaItemLabels') return require(path.join(sourceRoot, 'components/MetaItem/getMetaItemLabels.js'));
                if (['./discoveryCopy', './discoveryPolicy', './heroMotionPolicy'].includes(name)) return load('routes/Board/' + name.slice(2) + '.js');
                if (name === '../../common/watchCategories') return require(path.join(sourceRoot, 'common/watchCategories.js'));
                if (['./Facts', './Links', './Actions'].includes(name)) return { __esModule: true, default: Symbol(name) };
                if (Object.hasOwn(dependencies, name)) return dependencies[name];
                if (name === './styles') return styles;
                if (name.endsWith('.less')) return styleModule;
                if (name === '../format') return load('routes/Details/format.ts');
                if (name === '../useRowMenu') return { __esModule: true, default: () => ({ open: false, closeMenu: empty, labelProps: {}, menuProps: {} }) };
                if (name === '../useEpisodeNavigation') return { __esModule: true, default: () => ({ openEpisode: empty }) };
                if (name === './useScrollMemory') return { getScrollParent: () => null };
                if (name.startsWith('stremio/components/')) return { __esModule: true, default: Symbol(name) };
                return require(name);
            },
        }, { filename });
        modules.set(relative, module.exports);
        return module.exports;
    }
    function imageHarness(initial) {
        const Image = load('components/Image/Image.tsx').default;
        let props = initial, identity, slots = [], tree;
        const render = (next = props) => {
            props = next;
            const wrapper = Image(props);
            if (wrapper.key !== identity) { identity = wrapper.key; slots = []; }
            stateSlots = slots; cursor = 0;
            tree = wrapper.type(wrapper.props);
            return tree;
        };
        render();
        return {
            render,
            get tree() { return tree; },
            fail() {
                assert.equal(tree?.type, 'img', 'An image candidate must exist before its failure');
                const handler = tree.props.onError;
                assert.equal(typeof handler, 'function', 'Every candidate must handle its own failure');
                handler({ currentTarget: { getAttribute: () => tree.props.src, style: {} } });
                return render();
            },
        };
    }
    const Image = load('components/Image/Image.tsx').default;
    function componentHarness(Component, initial) {
        let props = initial, slots = [], tree;
        const render = (next = props) => {
            props = next; stateSlots = slots; cursor = 0;
            tree = Component(props);
            return tree;
        };
        render();
        return { render, get tree() { return tree; } };
    }
    return { load, imageHarness, componentHarness, Image, Icon, Button, Popup };
}
function find(tree, predicate) {
    if (!tree || typeof tree !== 'object') return [];
    const own = predicate(tree) ? [tree] : [];
    return own.concat((tree.props?.children ?? []).flat(Infinity).flatMap((child) => find(child, predicate)));
}
function text(tree) {
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
    return (tree?.props?.children ?? []).flat(Infinity).map(text).join(' ');
}
const poster = 'https://metadata.example/poster.jpg';
const background = 'https://metadata.example/background.jpg';
const thumbnail = 'https://metadata.example/episode.jpg';
const missing = () => ({ type: 'span', props: { children: ['Artwork unavailable'] } });

test('Image exhausts distinct declared candidates in order before the neutral fallback', () => {
    const { imageHarness } = fixture();
    const h = imageHarness({ src: poster, fallbackSources: [null, ' ', background, poster, background], renderFallback: missing });
    assert.equal(h.tree.props.src, poster);
    h.fail(); assert.equal(h.tree.props.src, background);
    h.fail(); assert.equal(h.tree.type, 'span');
    assert.match(text(h.tree), /Artwork unavailable/);
});

test('missing or invalid primary artwork uses the alternate without the primary srcSet', () => {
    const { imageHarness } = fixture();
    for (const src of [undefined, '', '   ', 42, { url: poster }]) {
        const h = imageHarness({ src, srcSet: poster + ' 2x', fallbackSources: [background], renderFallback: missing });
        assert.equal(h.tree.type, 'img');
        assert.equal(h.tree.props.src, background);
        assert.equal(h.tree.props.srcSet, undefined);
        h.fail(); assert.equal(h.tree.type, 'span');
    }
    const absent = imageHarness({ src: '', fallbackSources: [null, undefined, ''], renderFallback: missing });
    assert.equal(absent.tree.type, 'span');
});

test('legacy single fallback also handles failure and never loops or displays an empty source', () => {
    const failures = [];
    const { imageHarness } = fixture();
    const h = imageHarness({ src: poster, fallbackSrc: background, onError: () => failures.push('error') });
    h.fail(); assert.equal(h.tree.props.src, background);
    h.fail(); assert.equal(h.tree, null);
    assert.equal(h.render(), null);
    assert.equal(failures.length, 2);
});

test('a duplicate late error cannot skip the current candidate or revive exhausted artwork', () => {
    const { imageHarness } = fixture();
    const h = imageHarness({ src: poster, fallbackSources: [background], renderFallback: missing });
    const oldFailure = h.tree.props.onError;
    h.fail();
    oldFailure({}); h.render();
    assert.equal(h.tree.props.src, background);
    h.fail();
    oldFailure({}); h.render();
    assert.equal(h.tree.type, 'span');
});

test('changed primary or fallback metadata recovers while identical arrays retain failure state', () => {
    const { imageHarness } = fixture();
    const h = imageHarness({ src: poster, fallbackSources: [background], renderFallback: missing });
    const abandonedFailure = h.tree.props.onError;
    h.fail(); h.fail();
    h.render({ src: poster, fallbackSources: [background], renderFallback: missing });
    assert.equal(h.tree.type, 'span', 'A new array with unchanged URLs must not restart failed requests');
    const updated = 'https://metadata.example/new-background.jpg';
    h.render({ src: poster, fallbackSources: [updated], renderFallback: missing });
    assert.equal(h.tree.props.src, poster);
    h.fail(); assert.equal(h.tree.props.src, updated);
    h.render({ src: 'https://metadata.example/new-poster.jpg', fallbackSources: [updated], renderFallback: missing });
    abandonedFailure({}); h.render();
    assert.equal(h.tree.props.src, 'https://metadata.example/new-poster.jpg');
});

test('Image keeps lazy and async defaults while honoring explicit loading and decoding', () => {
    const { imageHarness } = fixture();
    const lazy = imageHarness({ src: poster });
    assert.equal(lazy.tree.props.loading, 'lazy');
    assert.equal(lazy.tree.props.decoding, 'async');
    const eager = imageHarness({ src: poster, fallbackSources: [background], loading: 'eager', decoding: 'sync', alt: 'Title', className: 'art' });
    for (const image of [eager.tree, eager.fail()]) {
        assert.equal(image.props.loading, 'eager');
        assert.equal(image.props.decoding, 'sync');
        assert.equal(image.props.alt, 'Title');
        assert.equal(image.props.className, 'art');
    }
});

test('responsive candidates cannot override the declared fallback source', () => {
    const { imageHarness } = fixture();
    const h = imageHarness({ src: poster, srcSet: poster + ' 2x', fallbackSources: [background] });
    assert.equal(h.tree.props.srcSet, poster + ' 2x');
    h.fail(); assert.equal(h.tree.props.srcSet, undefined);
    assert.equal(h.tree.props.src, background);
});

test('movie, series and anime cards recover declared background art and keep a clear title fallback', () => {
    for (const type of ['movie', 'series', 'anime']) {
        const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
        const props = { type, name: 'A real title', poster, background, posterShape: 'poster' };
        const tree = MetaItem(props), image = find(tree, (node) => node.type === f.Image)[0];
        const h = f.imageHarness(image.props);
        h.fail(); assert.equal(h.tree.props.src, background);
        h.fail();
        assert.match(text(h.tree), /A real title/);
        assert.match(text(h.tree), /Artwork unavailable/);
        assert.match(text(h.tree), new RegExp(type, 'i'));
        assert.equal(h.tree.props['aria-hidden'], 'true', 'The link already exposes the title once');
    }
});

test('structured card posters preserve their shape and overlay while recovering artwork', () => {
    const f = fixture(), MetaItem = f.load('components/MetaItem/MetaItem.js');
    const overlay = { type: 'span', props: { children: ['Existing overlay'] } };
    const tree = MetaItem({ type: 'series', name: 'Series title', poster: { src: poster, shape: 'landscape', overlay }, background });
    assert.match(tree.props.className, /poster-shape-landscape/);
    assert.ok(find(tree, (node) => node === overlay).length);
    const h = f.imageHarness(find(tree, (node) => node.type === f.Image)[0].props);
    h.fail(); assert.equal(h.tree.props.src, background);
});

test('detail hero and background use only declared title art and recover when all images fail', () => {
    const f = fixture();
    const HeroArt = f.load('routes/Details/HeroArt/HeroArt.tsx').default;
    const Background = f.load('routes/Details/Background/Background.tsx').default;
    const hero = HeroArt({ art: background, poster, still: thumbnail, logo: null, name: 'Title', blurred: true });
    const images = find(hero, (node) => node.type === f.Image);
    const art = f.imageHarness(images[0].props), still = f.imageHarness(images[1].props);
    assert.equal(art.tree.props.src, background);
    art.fail(); assert.equal(art.tree.props.src, poster);
    art.fail(); assert.notEqual(art.tree, null);
    assert.equal(find(art.tree, (node) => node.type === 'img').length, 0);
    assert.match(still.tree.props.className, /blurred/);
    still.fail(); assert.equal(still.tree, null, 'A failed episode overlay must reveal title art, not an unblurred still');
    const backdrop = f.imageHarness(find(Background({ src: null, fallbackSrc: poster }), (node) => node.type === f.Image)[0].props);
    assert.equal(backdrop.tree.props.src, poster);
    backdrop.fail(); assert.notEqual(backdrop.tree, null);
    const noArt = find(HeroArt({ art: null, poster: null, logo: null, name: 'Title' }), (node) => node.type === f.Image)[0];
    assert.notEqual(f.imageHarness(noArt.props).tree, null);
});

test('unseen episode artwork is withheld; revealed and watched artwork retains all fallbacks', () => {
    for (const { hideSpoilers, watched, blurred } of [
        { hideSpoilers: true, watched: false, blurred: true },
        { hideSpoilers: true, watched: true, blurred: false },
        { hideSpoilers: false, watched: false, blurred: false },
    ]) {
        const f = fixture({ hideSpoilers }), Video = f.load('routes/Details/Videos/Video.tsx').default;
        const tree = Video({
            video: { id: 'series:1:2', title: 'Episode title', thumbnail, season: 1, episode: 2, watched, deepLinks: { metaDetailsStreams: '/episode' } },
            poster, background, selected: false, seasonWatched: false, minutesLeft: null,
            onSelect() {}, onMarkVideoWatched() {}, onMarkSeasonWatched() {},
        });
        const popup = find(tree, (node) => node.type === f.Popup)[0];
        const row = popup.props.renderLabel({ children: null, ref: null });
        const h = f.imageHarness(find(row, (node) => node.type === f.Image)[0].props);
        for (const expected of (blurred ? [] : [thumbnail, poster, background])) {
            assert.equal(h.tree.props.src, expected);
            assert.equal(h.tree.props.className.includes('blurred'), blurred);
            h.fail();
        }
        assert.match(text(h.tree), /Episode 2/);
        assert.doesNotMatch(text(h.tree), /Episode title/);
        assert.equal(find(h.tree, (node) => node.type === 'img').length, 0);
    }
});


const featuredTitle = (overrides = {}) => ({
    id: 'fixture:featured', type: 'movie', name: 'Featured title',
    poster, background, logo: 'https://metadata.example/logo.png', ...overrides,
});
const artworkNode = (tree, className) => find(tree, (node) =>
    typeof node.props?.className === 'string' && node.props.className.split(' ').includes(className))[0];

test('Home backdrop failures use the same title poster and preserve carousel image attributes', () => {
    const f = fixture(), BoardHero = f.load('routes/Board/BoardHero.js');
    const tree = f.componentHarness(BoardHero, { items: [featuredTitle()], preserveOrder: true }).tree;
    const node = artworkNode(tree, 'backdrop');
    const h = f.imageHarness(node.props);
    assert.equal(h.tree.props.src, background);
    h.fail();
    assert.equal(h.tree?.props.src, poster, 'The hero should recover the declared poster after a backdrop failure');
    assert.equal(h.tree.props.className.includes('active'), true);
    assert.equal(h.tree.props.loading, 'eager');
    assert.equal(h.tree.props.decoding, 'async');
    assert.equal(h.tree.props.alt, '');
    assert.equal(h.tree.props['aria-hidden'], 'true');
    h.fail();
    assert.equal(h.tree.type, 'div', 'Exhausted art uses an original illustrated background');
    assert.match(h.tree.props.style.background, /\/books-assets\/illustrations\/[a-z-]+\.webp/);
    assert.equal(h.tree.props.title, 'Illustrated placeholder');
    assert.equal(tree.props['aria-roledescription'], 'carousel');
    assert.equal(find(tree, (child) => child.type === 'h2' && text(child) === 'Featured title').length, 1);
});

test('Home keeps the title and details link when no featured artwork is available', () => {
    const f = fixture(), BoardHero = f.load('routes/Board/BoardHero.js');
    const item = featuredTitle({ poster: null, background: null, logo: null });
    const tree = f.componentHarness(BoardHero, { items: [item], preserveOrder: true }).tree;
    assert.equal(tree.props['aria-roledescription'], 'carousel');
    assert.equal(find(tree, (node) => node.type === 'h2' && text(node) === item.name).length, 1);
    assert.equal(find(tree, (node) => node.props?.href === '#/detail/movie/fixture%3Afeatured').length, 1);
    const art = f.imageHarness(artworkNode(tree, 'backdrop').props).tree;
    assert.equal(art.props.title, 'Illustrated placeholder');
    assert.match(art.props.style.background, /\/books-assets\/illustrations\/[a-z-]+\.webp/);
});

test('a corrected Home logo URL retries for the same title without duplicating the accessible heading', () => {
    const f = fixture(), BoardHero = f.load('routes/Board/BoardHero.js');
    const initial = { items: [featuredTitle()], preserveOrder: true };
    const component = f.componentHarness(BoardHero, initial);
    const logo = artworkNode(component.tree, 'logo');
    const h = logo.type === f.Image ? f.imageHarness(logo.props) : null;
    if (h) {
        h.fail();
        assert.match(text(h.tree), /Featured title/);
        assert.equal(h.tree.props['aria-hidden'], 'true');
    } else {
        logo.props.onError({});
    }
    component.render();
    if (h) {
        h.render(artworkNode(component.tree, 'logo').props);
        assert.notEqual(h.tree.type, 'img', 'Unchanged failed artwork must stay failed');
    }
    const updatedLogo = 'https://metadata.example/corrected-logo.png';
    component.render({ ...initial, items: [featuredTitle({ logo: updatedLogo })] });
    const updated = artworkNode(component.tree, 'logo');
    assert.ok(updated, 'A failed old URL must not suppress a corrected logo for the same title');
    assert.equal(updated.props.src, updatedLogo);
    if (h) {
        h.render(updated.props);
        assert.equal(h.tree.props.src, updatedLogo);
    }
    assert.equal(find(component.tree, (node) => node.type === 'h2' && text(node) === 'Featured title').length, 1);
});

test('MetaPreview falls back from backdrop to poster while preserving its title and actions', () => {
    const f = fixture(), MetaPreview = f.load('components/MetaPreview/MetaPreview.tsx').default;
    const show = { href: '#/detail/movie/fixture' };
    const tree = MetaPreview({ name: 'Preview title', background, poster, show });
    const h = f.imageHarness(artworkNode(tree, 'image').props);
    assert.equal(h.tree.props.src, background);
    h.fail(); assert.equal(h.tree?.props.src, poster);
    h.fail(); assert.match(h.tree.props.style.background, /\/books-assets\/illustrations\/[a-z-]+\.webp/);
    const title = f.imageHarness(artworkNode(tree, 'logo').props);
    assert.match(text(title.tree), /Preview title/);
    assert.ok(find(tree, (node) => node.props?.show === show).length, 'Show action remains intact when art fails');
});

test('poster-only MetaPreview renders artwork and changed metadata restores an exhausted preview', () => {
    const f = fixture(), MetaPreview = f.load('components/MetaPreview/MetaPreview.tsx').default;
    const node = artworkNode(MetaPreview({ name: 'Preview title', background: null, poster }), 'image');
    assert.ok(node, 'A usable poster must render without a backdrop');
    const h = f.imageHarness(node.props);
    assert.equal(h.tree.props.src, poster);
    h.fail(); assert.equal(h.tree.props.title, 'Illustrated placeholder');
    const updatedPoster = 'https://metadata.example/updated-preview.jpg';
    h.render(artworkNode(MetaPreview({ name: 'Preview title', background: null, poster: updatedPoster }), 'image').props);
    assert.equal(h.tree.props.src, updatedPoster);
    const missing = artworkNode(MetaPreview({ name: 'Preview title', background: ' ', poster: '' }), 'image');
    assert.equal(f.imageHarness(missing.props).tree.props.title, 'Illustrated placeholder');
});

test('next-episode popup recovers thumbnail, poster and background without losing spoiler protection', () => {
    for (const { type, hideSpoilers, watched, blurred } of [
        { type: 'series', hideSpoilers: true, watched: false, blurred: true },
        { type: 'anime', hideSpoilers: true, watched: false, blurred: true },
        { type: 'series', hideSpoilers: true, watched: true, blurred: false },
        { type: 'anime', hideSpoilers: false, watched: false, blurred: false },
        { type: 'movie', hideSpoilers: true, watched: false, blurred: false },
    ]) {
        const f = fixture({ hideSpoilers }), NextVideoPopup = f.load('routes/Player/NextVideoPopup/NextVideoPopup.js');
        const tree = NextVideoPopup({ metaItem: { id: 'show', name: 'Title', type, poster, background },
            nextVideo: { id: 'show:1:2', title: 'Next episode', season: 1, episode: 2, thumbnail, watched }, isEpg: false });
        const h = f.imageHarness(find(tree, (node) => node.type === f.Image)[0].props);
        for (const expected of [thumbnail, poster, background]) {
            assert.equal(h.tree?.props.src, expected);
            assert.equal(h.tree.props.className.includes('blurred'), blurred);
            h.fail();
        }
        assert.equal(h.tree.type, f.Icon);
        assert.equal(find(tree, (node) => node.type === f.Button).length, 2);
    }
});

test('next-episode popup uses background-only art without requesting an empty thumbnail', () => {
    const f = fixture(), NextVideoPopup = f.load('routes/Player/NextVideoPopup/NextVideoPopup.js');
    const tree = NextVideoPopup({ metaItem: { type: 'series', background }, nextVideo: { watched: false }, isEpg: false });
    const h = f.imageHarness(find(tree, (node) => node.type === f.Image)[0].props);
    assert.equal(h.tree?.props.src, background);
    h.fail(); assert.equal(h.tree.type, f.Icon);
});


test('Home shelves recover alternate art, corrected posters and Anime labels', () => {
    const f = fixture(), DiscoveryShelves = f.load('routes/Board/DiscoveryShelves.js');
    const item = featuredTitle({ type: 'series', streamioAnime: true, imdbRating: '8.5' });
    const props = { sections: [{ id: 'anime', title: 'Anime', items: [item] }], pool: [item], loading: false, failures: 0, onRetry() {} };
    const component = f.componentHarness(DiscoveryShelves, props);
    const getArt = () => find(component.tree, (node) => node.type === f.Image || node.type === 'img')[0];
    const h = f.imageHarness(getArt().props);
    h.fail(); assert.equal(h.tree?.props.src, background);
    assert.equal(h.tree.props.loading, 'lazy');
    h.fail(); assert.match(text(h.tree), /Illustrated placeholder/);
    assert.match(h.tree.props.style.backgroundImage, /\/books-assets\/illustrations\/(?:anime-train|manga-sun)\.webp/);
    const link = find(component.tree, (node) => node.type === 'a')[0];
    assert.match(link.props['aria-label'], /Anime/);
    assert.match(text(component.tree), /Anime/);
    const updatedPoster = 'https://metadata.example/refreshed-shelf.jpg';
    component.render({ ...props, sections: [{ ...props.sections[0], items: [{ ...item, poster: updatedPoster }] }] });
    h.render(getArt().props);
    assert.equal(h.tree.props.src, updatedPoster, 'A new poster URL must recover without changing title identity');
});

test('Surprise me recovers background art and labels anime without losing its chosen title', () => {
    const f = fixture(), SurpriseMe = f.load('routes/Board/SurpriseMe.js');
    const item = featuredTitle({ type: 'series', streamioAnime: true, imdbRating: '8.5' });
    const props = { pool: [item], loading: false };
    const component = f.componentHarness(SurpriseMe, props);
    find(component.tree, (node) => node.type === 'button')[0].props.onClick();
    component.render();
    const getArt = () => find(component.tree, (node) => node.type === f.Image || node.type === 'img')[0];
    const h = f.imageHarness(getArt().props);
    h.fail(); assert.equal(h.tree?.props.src, background);
    h.fail(); assert.equal(h.tree.props.title, 'Illustrated placeholder');
    assert.match(text(component.tree), /Anime/);
    assert.match(text(component.tree), /Featured title/);
    component.render({ ...props, pool: [{ ...item, poster: null }] });
    assert.ok(getArt(), 'A chosen title with only a backdrop should still show art');
    h.render(getArt().props);
    assert.equal(h.tree.props.src, background);
});

test('poster-only native anime uses details while series-anime preserves episode navigation', () => {
    for (const [type, expected] of [['anime', 'Open details'], ['series', 'Explore episodes']]) {
        const f = fixture(), BoardHero = f.load('routes/Board/BoardHero.js');
        const item = featuredTitle({ type, background: null, streamioAnime: true });
        const tree = f.componentHarness(BoardHero, { items: [item], preserveOrder: true }).tree;
        const action = find(tree, (node) => node.type === f.Button)[0];
        assert.ok(action, 'Installed anime types with poster-only art must remain discoverable');
        assert.equal(text(action).trim(), expected);
        assert.match(action.props['aria-label'], new RegExp(expected + ': Featured title'));
        const art = f.imageHarness(artworkNode(tree, 'backdrop').props);
        assert.equal(art.tree.props.src, poster);
    }
});
