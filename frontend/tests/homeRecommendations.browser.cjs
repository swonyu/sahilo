// Mounted real Board + recommendation hooks with synthetic catalogue/auth boundary.
// Uses an existing Playwright installation and Chromium; no install, real accounts or provider IO.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
const root = path.resolve(__dirname, '..');
const files = ['Board.js', 'useRecommendations.js', 'watchHistory.js', 'recommendationPolicy.js', 'discoveryPolicy.js', 'discoveryCopy.js'];
const sources = Object.fromEntries(files.map((name) => [name, babel.transformSync(fs.readFileSync(path.join(root, 'src/routes/Board', name), 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename: name,
}).code]));
sources.accountStorage = fs.readFileSync(path.join(root, 'src/core/accountStorage.js'), 'utf8');
(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
    const errors = [], foreignRequests = [], checks = [];
    try {
        const page = await browser.newPage();
        page.on('pageerror', (error) => errors.push(String(error)));
        await page.route('**/*', (route) => {
            if (route.request().url() === 'http://127.0.0.1:18854/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' });
            foreignRequests.push(route.request().url()); return route.abort();
        });
        await page.goto('http://127.0.0.1:18854/');
        await page.addScriptTag({ path: path.join(root, 'node_modules/react/umd/react.development.js') });
        await page.addScriptTag({ path: path.join(root, 'node_modules/react-dom/umd/react-dom.development.js') });
        await page.evaluate((source) => {
            const load = (name, require) => { const module = { exports: {} }; new Function('module', 'exports', 'require', source[name])(module, module.exports, require); return module.exports; };
            const modules = {};
            const tags = ['Crime', 'Crime', 'Comedy', 'Comedy'];
            const items = tags.map((genre, index) => ({ id: `tt${index + 1}`, type: 'movie', name: `Fixture ${index + 1}`, genres: [genre], imdbRating: '8.5', releaseInfo: '2020', background: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=' }));
            window.__activeAccount = 'alice'; localStorage.clear(); localStorage.setItem('streamio-account', 'alice');
            const storage = load('accountStorage', () => ({ primeWorkspaceAccess() {} })).accountStorage;
            const Hero = ({ items, preserveOrder }) => React.createElement('section', { 'data-testid': 'hero', 'data-preserve-order': String(preserveOrder) },
                items.slice(0, 5).map((item) => React.createElement('p', { key: item.id, 'data-id': item.id }, item.recommendationReason)));
            const mocks = {
                react: React,
                classnames: (...args) => args.filter(Boolean).join(' '),
                'stremio/common/useTranslate': () => ({ string: (value) => value }),
                'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' } }) },
                'stremio/common/useVisibleCatalogs': { default: () => ({ catalogRows: [], scrollContainerRef: React.useRef(null), onScroll() {} }) },
                'stremio/common': { useStreamingServer: () => ({ settings: null }), useNotifications: () => ({}), useProfile: () => ({ settings: {} }), withCoreSuspender: (component) => component },
                'stremio/components': { MainNavBars: ({ children }) => React.createElement('main', null, children), EventModal: () => null, MetaRow: () => null },
                './useBoard': () => [{ catalogs: [] }, () => {}],
                './useContinueWatchingPreview': () => ({ items: [] }), './useLiveTvContinueWatching': { default: () => ({ items: [] }) },
                './styles': new Proxy({}, { get: (_, key) => key }), './BoardHero': Hero,
                './useDiscovery': () => ({ items, loading: false, failures: 0, retry() {} }),
                './DiscoveryShelves': () => null, './ReadingShelves': () => null, './CommunityShelf': () => null, './SurpriseMe': () => null,
                'stremio/App/NeonWinnerAnnouncement/NeonRoundPanel': { default: () => null },
                'stremio/App/NeonWinnerAnnouncement/neonFeatureFlags': { roundPanel: false }, './StreamingServerWarning': { default: () => null },
                'stremio/core/accountStorage': { isWebsiteAccount: () => true, getActiveAccountId: () => window.__activeAccount },
            };
            const require = (name) => {
                if (Object.hasOwn(mocks, name)) return mocks[name];
                const file = name.replace(/^\.\//, '') + '.js';
                if (!source[file]) throw Error(`Unexpected fixture import: ${name}`);
                return modules[file] || (modules[file] = load(file, require));
            };
            const Board = load('Board.js', require), app = ReactDOM.createRoot(document.getElementById('root'));
            ReactDOM.flushSync(() => app.render(React.createElement(Board)));
            const rows = (ids) => ({ items: Object.fromEntries(ids.map((id) => [id, { _id: id, type: 'movie', _mtime: new Date().toISOString(),
                state: { timeWatched: 3600000, duration: 5400000, lastWatched: new Date().toISOString() } }])) });
            window.__write = (ids) => storage.setItem('library_recent', JSON.stringify(rows(ids)));
            window.__clear = () => storage.removeItem('library_recent');
            window.__switch = (owner, ids = []) => {
                window.__activeAccount = owner;
                if (owner) localStorage.setItem('streamio-account', owner);
                localStorage.setItem('library_recent', JSON.stringify(rows(ids)));
                window.dispatchEvent(new Event('streamio:account-updated'));
            };
            window.__unmount = () => ReactDOM.flushSync(() => app.unmount());
        }, sources);
        const ids = () => page.locator('[data-testid="hero"] [data-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.id));
        const baseline = await ids(); assert.equal(baseline.length, 4); checks.push('mounted real Board cold start');
        assert.equal(await page.locator('[data-testid="hero"]').getAttribute('data-preserve-order'), 'true');
        await page.evaluate(() => window.__write(['tt1']));
        await page.waitForFunction(() => document.querySelector('[data-testid="hero"] [data-id]')?.dataset.id === 'tt2' && !document.querySelector('[data-id="tt1"]'));
        assert.ok(!(await ids()).includes('tt1')); checks.push('same-tab recent-only viewing reranks without reload');
        await page.evaluate(() => window.__write(['tt3']));
        await page.waitForFunction(() => document.querySelector('[data-testid="hero"] [data-id]')?.dataset.id === 'tt4');
        checks.push('changed taste changes the leading pick');
        await page.evaluate(() => window.__clear());
        await page.waitForFunction((expected) => JSON.stringify([...document.querySelectorAll('[data-testid="hero"] [data-id]')].map((node) => node.dataset.id)) === expected, JSON.stringify(baseline));
        checks.push('history clear restores cold start');
        await page.evaluate(() => window.__write(['tt1']));
        await page.waitForFunction(() => document.querySelector('[data-testid="hero"] [data-id]')?.dataset.id === 'tt2' && !document.querySelector('[data-id="tt1"]'));
        await page.evaluate(() => window.__switch(null, ['tt1']));
        await page.waitForFunction((expected) => JSON.stringify([...document.querySelectorAll('[data-testid="hero"] [data-id]')].map((node) => node.dataset.id)) === expected, JSON.stringify(baseline));
        checks.push('logout/loading owner absence clears prior personalization');
        await page.evaluate(() => window.__switch('bob', ['tt3']));
        await page.waitForFunction(() => document.querySelector('[data-testid="hero"] [data-id]')?.dataset.id === 'tt4');
        checks.push('account hydration uses only new owner history');
        await page.evaluate(() => window.__write(['tt1', 'tt2', 'tt3', 'tt4']));
        await page.getByText('End of featured titles.').waitFor();
        assert.equal(await page.getByRole('link', { name: 'Browse more titles' }).getAttribute('href'), '#/discover');
        assert.equal(await page.locator('[data-testid="hero"]').count(), 0); checks.push('all seen has a real Browse state, not a loading skeleton');
        await page.evaluate(() => window.__unmount()); assert.equal(await page.locator('#root').textContent(), ''); checks.push('component unmount cleanup');
        assert.deepEqual(errors, []); assert.deepEqual(foreignRequests, []); checks.push('no browser exceptions or external/provider requests');
        console.log(JSON.stringify({ checks: checks.length, passed: checks, browser: await browser.version(), limits: 'Synthetic catalogue/account boundary; child layout/motion tested separately. No physical device or production data.' }, null, 2));
    } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
