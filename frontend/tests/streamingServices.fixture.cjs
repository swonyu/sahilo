// Builds a loopback-only browser fixture from the real Services page and nav shell.
// Core, gateway, icons and the horizontal search bar are explicit stubs. Movie artwork uses the app's public image host.
const fs = require('node:fs');
const path = require('node:path');
const webpack = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const root = path.resolve(__dirname, '..');
const output = process.env.SERVICES_FIXTURE_OUTPUT || '/tmp/streamio-services-fixture';
const inputs = path.join(output, 'inputs');
fs.mkdirSync(inputs, { recursive: true });
const write = (name, value) => { const target = path.join(inputs, name); fs.writeFileSync(target, value); return target; };
const config = write('config.js', `Object.defineProperty(exports, '__esModule', { value: true }); const React = require('react');
const { INTERFACE_LANGUAGE, applyInterfaceDocument } = require(${JSON.stringify(path.join(root, 'src/common/interfaceLanguage'))});
applyInterfaceDocument(document);
exports.useTranslation = () => ({ i18n: { language: INTERFACE_LANGUAGE }, t: value => value });
exports.isWebsiteAccount = () => true;
exports.default = () => ({ username: 'Fixture', atlas: new URLSearchParams(location.search).get('owner') === '1' });
exports.useContentGamepadNavigation = () => {};
exports.useVerticalNavGamepadNavigation = () => {};
exports.withCoreSuspender = component => component;
`);
const profile = write('profile.js', `module.exports = () => ({ addons: [], auth: null });`);
const account = write('account.js', `
let account = 'fixture-account';
localStorage.setItem('streamio-account', account);
window.__collectionsSwitchAccount = () => {
    account = account === 'fixture-account' ? 'second-fixture' : 'fixture-account';
    localStorage.removeItem('library_recent');
    localStorage.setItem('streamio-account', account);
    window.dispatchEvent(new Event('streamio:account-updated'));
};
exports.isWebsiteAccount = () => true;
exports.getActiveAccountId = () => account;
`);
const core = write('core.js', `
let state = {};
const listeners = new Set();
const reads = () => JSON.parse(localStorage.getItem('library_recent') || '{"uid":null,"items":{}}');
const emit = () => listeners.forEach(listener => listener(['meta_details']));
const saved = id => reads().items[id]?.removed === false;
const calls = window.__collectionsCalls = [];
window.__collectionsSeed = ids => {
    const library = { uid: null, items: {} };
    for (const id of ids) library.items[id] = { _id:id, type:'movie', removed:false };
    localStorage.setItem('library_recent', JSON.stringify(library));
    window.dispatchEvent(new Event('streamio:library-updated'));
};
const fixtureCore = {
    on: (_, listener) => listeners.add(listener),
    off: (_, listener) => listeners.delete(listener),
    transport: {
        getState: async model => model === 'ctx' ? { profile: { auth:null } } : state,
        dispatch: async (action, model) => {
            calls.push(action);
            if (action.action === 'Load' && model === 'meta_details') {
                const path = action.args.args.metaPath;
                const selected = { metaPath:path };
                state = { selected, metaItem:null }; emit();
                setTimeout(() => {
                    if (state.selected !== selected) return;
                    state = { selected, metaItem:{ content: window.__collectionsFailId === path.id
                        ? { type:'Err' } : { type:'Ready', content:{ id:path.id, type:'movie', name:'Fixture film', inLibrary:saved(path.id) } } } };
                    emit();
                }, window.__collectionsDelay || 35);
            }
            if (action.args?.action === 'AddToLibrary') {
                const id = action.args.args.id, library = reads();
                library.items[id] = { _id:id, type:'movie', removed:false };
                localStorage.setItem('library_recent', JSON.stringify(library));
                window.dispatchEvent(new Event('streamio:library-updated'));
                state.metaItem.content.content.inLibrary = true; emit();
            }
            if (action.action === 'Unload' && model === 'meta_details') { state = {}; emit(); }
            document.getElementById('fixture-core-calls')?.replaceChildren(
                'Core calls: ' + calls.filter(call => call.action === 'Load').length + ' loads · ' +
                calls.filter(call => call.args?.action === 'AddToLibrary').length + ' adds · ' +
                calls.filter(call => call.action === 'Unload').length + ' unloads');
        },
    },
};
exports.default = () => fixtureCore;
`);
const routeFocus = write('routeFocus.js', `exports.useRouteActive = () => true;`);
const icons = write('icons.js', `const React = require('react'); exports.default = props => <svg className={props.className} aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" fill="currentColor" /></svg>;`);
const feedback = write('feedback.js', `module.exports = () => null;`);
const components = write('components.js', `const React = require('react'); exports.Image = ({ className, alt }) => <span className={className} role="img" aria-label={alt} />; exports.MainNavBars = require(${JSON.stringify(path.join(root, 'src/components/MainNavBars/MainNavBars.tsx'))}).default;`);
const nav = write('nav.js', `const React = require('react'); exports.VerticalNavBar = require(${JSON.stringify(path.join(root, 'src/components/NavBar/VerticalNavBar'))}); exports.HorizontalNavBar = props => <header className={props.className} style={{ height: '4rem', padding: '1rem', background: '#15151e' }}>Streamio · Local Services fixture</header>;`);
const entry = write('entry.js', `const React = require('react'); const { createRoot } = require('react-dom/client'); const { HashRouter, Routes, Route, Link, useLocation } = require('react-router-dom');
const { ServicesContent, ServicesStatus } = require(${JSON.stringify(path.join(root, 'src/routes/StreamingServices/StreamingServices.js'))});
const { MainNavBars } = require('./components');
const catalog = (name, type = 'movie', id = name + type) => ({ name, type, id });
const sample = [{ transportUrl: 'https://catalog.example.invalid/manifest.json', manifest: { name: 'Synthetic catalog fixture', catalogs: [catalog('Netflix'), catalog('Netflix Series', 'series'), catalog('Apple TV+'), catalog('Disney+'), catalog('HBO Max', 'series'), catalog('STARZ'), catalog('STARZPLAY', 'series'), catalog('Prime Video'), catalog('MUBI'), catalog('Netflix Popular'), catalog('After Netflix'), catalog('Shahid')] } }];
const compact = [{ transportUrl: 'https://catalog.example.invalid/manifest.json', manifest: { name: 'Synthetic catalog fixture', catalogs: ['Netflix', 'Prime Video', 'Disney+', 'Apple TV+', 'HBO Max'].flatMap(name => [catalog(name), catalog(name, 'series')]) } }];
const allServices = [{ transportUrl: 'https://catalog.example.invalid/manifest.json', manifest: { name: 'Synthetic catalog fixture', catalogs: ['Netflix', 'Prime Video', 'Disney+', 'Apple TV+', 'HBO', 'HBO Max', 'Hulu', 'MUBI', 'Paramount+', 'Peacock', 'Peacock Premium', 'Crunchyroll', 'Shahid', 'STARZ', 'STARZPLAY'].flatMap(name => [catalog(name), catalog(name, 'series')]) } }];
const qualified = [{ transportUrl: 'https://catalog.example.invalid/manifest.json', manifest: { name: 'Synthetic catalog fixture', catalogs: [catalog('Netflix Popular')] } }];
const arabicContent = [{ transportUrl: 'https://catalog.example.invalid/manifest.json', manifest: { name: 'المجموعات العربية', catalogs: [catalog('شاهد مسلسلات', 'series'), catalog('شاهد أفلام')] } }];
function Screen() { const location = useLocation(); const mode = new URLSearchParams(location.search).get('fixture');
if (mode === 'loading') return <ServicesStatus loading />;
if (mode === 'error') return <ServicesStatus onRetry={() => { window.location.hash = '#/services'; }} />;
return <ServicesContent profile={{ auth: null }} addons={mode === 'empty' ? [] : mode === 'all-services' ? allServices : mode === 'expanded' ? sample : mode === 'qualified' ? qualified : mode === 'arabic-content' ? arabicContent : compact} />; }
function CollectionFixtureControls() {
    const location = useLocation();
    const [account, setAccount] = React.useState(1);
    if (!new URLSearchParams(location.search).has('collectionFixture')) return null;
    return <details style={{position:'fixed', insetInlineEnd:8, bottom:8, zIndex:20, maxWidth:'calc(100% - 16px)', padding:8, background:'#232232'}}>
        <summary>Local collection fixture controls</summary>
        <button type="button" onClick={() => window.__collectionsSeed(['tt0372784'])}>Seed Batman Begins</button>
        <button type="button" onClick={() => window.__collectionsSeed([])}>Clear fixture Library</button>
        <label><input type="checkbox" onChange={event => { window.__collectionsFailId = event.target.checked ? 'tt0468569' : null; }} />Fail The Dark Knight</label>
        <label><input type="checkbox" onChange={event => { window.__collectionsDelay = event.target.checked ? 4000 : 35; }} />Slow metadata</label>
        <button type="button" onClick={() => { window.__collectionsSwitchAccount(); setAccount(n => n === 1 ? 2 : 1); }}>Switch fixture account</button>
        <p>Fixture account {account}</p>
        <p id="fixture-core-calls" aria-live="polite">Core calls: 0 loads · 0 adds · 0 unloads</p>
    </details>;
}
function MovieDetails() { const location = useLocation(); return <main><h2>Movie details fixture</h2><p>{location.pathname}</p><Link to={location.state?.from || '/services'}>Back to collection</Link></main>; }
function Browse() { return <MainNavBars route="discover" className="fixture-route"><div style={{ padding: '1rem' }}><h2>Browse route fixture</h2><p>Catalog destination reached. No provider request was made.</p><Link to="/services">Back to services</Link></div></MainNavBars>; }
createRoot(document.getElementById('root')).render(<div style={{width:'100%',height:'100%'}}><HashRouter><Routes><Route path="/services" element={<Screen />} /><Route path="/discover/*" element={<Browse />} /><Route path="/metadetails/*" element={<MovieDetails />} /><Route path="*" element={<Screen />} /></Routes><CollectionFixtureControls /></HashRouter></div>);
`);
webpack({ mode: 'development', context: root, devtool: false, entry, output: { path: output, filename: 'fixture.js' }, resolve: {
    extensions: ['.tsx', '.ts', '.js', '.json', '.less'], modules: [path.join(root, 'node_modules'), 'node_modules'], symlinks: true,
    alias: { 'react-i18next$': config, 'stremio/common/useWorkspaceAccess$': config, 'stremio/core/accountStorage$': account, 'stremio/core/useCore$': core, 'stremio/common/useRouteFocused$': routeFocus,
        'stremio/services/GamepadNavigation$': config, 'stremio/common/CoreSuspender$': config, 'stremio/common/useProfile$': profile,
        'stremio/components$': components, 'stremio/components/NavBar$': nav, '@stremio/stremio-icons/react$': icons,
        './FeedbackDialog$': feedback, stremio: path.join(root, 'src'), },
}, resolveLoader: { modules: [path.join(root, 'node_modules')] }, module: { rules: [
    { test: /\.js$/, exclude: /node_modules/, use: { loader: 'babel-loader', options: { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] } } },
    { test: /\.tsx?$/, use: { loader: 'ts-loader', options: { transpileOnly: true, configFile: path.join(root, 'tsconfig.json') } } },
    { test: /\.less$/, use: [{ loader: MiniCssExtractPlugin.loader, options: { esModule: false } }, { loader: 'css-loader', options: { esModule: false, modules: { localIdentName: '[name]__[local]' } } }, { loader: 'less-loader', options: { lessOptions: { javascriptEnabled: true } } }] },
] }, plugins: [new MiniCssExtractPlugin({ filename: 'fixture.css' })], optimization: { minimize: false }, performance: false }, (error, stats) => {
    if (error || stats.hasErrors()) { console.error(error || stats.toString({ all: false, errors: true })); process.exitCode = 1; return; }
    fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Streamio Services local fixture</title><link rel="stylesheet" href="fixture.css"><style>*{box-sizing:border-box}html,body,#root{width:100%;height:100%;margin:0}body{font:16px Arial,sans-serif;background:#101018;color:#f5f5fa;--horizontal-nav-bar-size:4rem;--vertical-nav-bar-size:6rem;--safe-area-inset-left:0px;--safe-area-inset-right:0px;--safe-area-inset-top:0px;--safe-area-inset-bottom:0px;--primary-foreground-color:#f5f5fa;--primary-accent-color:#ff8f86}a{color:inherit}.fixture-route{width:100%;height:100%}</style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');
    console.log(`Fixture built at ${output}. Serve on loopback only. This is not the production application.`);
});
