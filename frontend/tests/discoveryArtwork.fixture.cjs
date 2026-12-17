// Streamio artwork recovery fixture, 2026. GPL-2.0; see frontend/LICENSE.md.
// Real React components and styles; synthetic metadata, navigation and community responses.
const fs = require('node:fs');
const path = require('node:path');
const webpack = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const root = path.resolve(__dirname, '..');
const output = process.env.DISCOVERY_ARTWORK_FIXTURE_OUTPUT;
if (!output || !path.isAbsolute(output)) throw Error('Set an absolute DISCOVERY_ARTWORK_FIXTURE_OUTPUT.');
const inputs = path.join(output, 'inputs');
fs.mkdirSync(inputs, { recursive: true });
const write = (name, source) => {
    const target = path.join(inputs, name);
    fs.writeFileSync(target, source, { flag: 'wx' });
    return target;
};
const translation = write('translation.js', "exports.useTranslation = () => ({ i18n: { language: 'en' } });");
const router = write('router.js', "exports.useNavigateWithOrigin = () => ({ navigateWithOrigin: href => window.__navigations.push(href) });");
const accounts = write('accounts.js', "exports.getActiveAccountId = () => 'artwork-fixture-account';");
const community = write('community.js', "exports.loadCommunity = ({ signal }) => new Promise((resolve, reject) => window.__communityRequests.push({ signal, resolve, reject }));");
const entry = write('entry.js', [
    "const React = require('react');",
    "const { createRoot } = require('react-dom/client');",
    "const { flushSync } = require('react-dom');",
    'const SurpriseMe = require(' + JSON.stringify(path.join(root, 'src/routes/Board/SurpriseMe.js')) + ');',
    'const DiscoveryShelves = require(' + JSON.stringify(path.join(root, 'src/routes/Board/DiscoveryShelves.js')) + ');',
    'const CommunityShelf = require(' + JSON.stringify(path.join(root, 'src/routes/Board/CommunityShelf.js')) + ');',
    'window.__navigations = [];',
    'window.__communityRequests = [];',
    "window.localStorage.setItem('streamio-account', 'artwork-fixture-account');",
    "const surpriseRoot = createRoot(document.getElementById('surprise'));",
    "const discoveryRoot = createRoot(document.getElementById('discovery'));",
    "const communityRoot = createRoot(document.getElementById('community'));",
    "window.__item = (id, poster, name = 'Fixture title') => ({",
    "    id, type: 'movie', name, poster, imdbRating: '8.1', releaseInfo: '1999',",
    '});',
    'window.__setPool = pool => flushSync(() => surpriseRoot.render(<SurpriseMe pool={pool} loading={false} />));',
    'window.__setDiscovery = items => flushSync(() => discoveryRoot.render(<DiscoveryShelves',
    "    sections={[{ id: 'fixture', title: 'Fixture recommendations', subtitle: 'Synthetic title metadata', items }]}",
    '    pool={items} loading={false} failures={0} onRetry={() => {}} />));',
    'window.__mountCommunity = () => flushSync(() => communityRoot.render(<CommunityShelf />));',
    'window.__resolveCommunity = items => {',
    '    const request = window.__communityRequests.at(-1);',
    "    if (!request || request.signal.aborted) throw Error('No active fixture community request');",
    '    request.resolve({ items, total: items.length, failures: 0 });',
    '};',
    'window.__setPool([]);',
    'window.__setDiscovery([]);',
    'window.__ready = true;',
].join('\n'));
webpack({
    mode: 'development', context: root, devtool: false, entry,
    output: { path: output, filename: 'fixture.js' },
    resolve: {
        extensions: ['.js', '.json', '.less'],
        modules: [path.join(root, 'node_modules'), 'node_modules'],
        alias: {
            'react-i18next$': translation, 'stremio-router$': router,
            'stremio/core/accountStorage$': accounts,
            [path.join(root, 'src/routes/Board/communityClient.js')]: community,
            stremio: path.join(root, 'src'),
        },
    },
    resolveLoader: { modules: [path.join(root, 'node_modules')] },
    module: { rules: [
        { test: /\.js$/, exclude: /node_modules/, use: { loader: 'babel-loader', options: {
            configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
        } } },
        { test: /\.less$/, use: [
            { loader: MiniCssExtractPlugin.loader, options: { esModule: false } },
            { loader: 'css-loader', options: { esModule: false, modules: { localIdentName: '[name]__[local]' } } },
            { loader: 'less-loader' },
        ] },
    ] },
    plugins: [new MiniCssExtractPlugin({ filename: 'fixture.css' })],
    optimization: { minimize: false }, performance: false,
}, (error, stats) => {
    if (error || stats.hasErrors()) {
        console.error(error || stats.toString({ all: false, errors: true }));
        process.exitCode = 1;
        return;
    }
    fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Discovery artwork recovery fixture</title><link rel="stylesheet" href="fixture.css"><style>*{box-sizing:border-box}html,body{margin:0;background:#101018;color:#fff;font:16px Arial}main{max-width:1000px;margin:auto;padding:20px}h1{font-size:1.25rem}#community{margin-top:24px}</style></head><body><main><h1>Discovery artwork recovery fixture</h1><div id="surprise"></div><div id="discovery"></div><div id="community"></div></main><script src="fixture.js"></script></body></html>', { flag: 'wx' });
    console.log('Built real discovery artwork components with synthetic inputs.');
});
