// Streamio mounted hero motion fixture, 2026. GPL-2.0; see frontend/LICENSE.md.
// Builds a loopback-only fixture mounting the real BoardHero React component.
// Catalog data, media query, controls, timers and page visibility are synthetic.
const fs = require('node:fs');
const path = require('node:path');
const webpack = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const root = path.resolve(__dirname, '..');
const output = process.env.BOARD_HERO_FIXTURE_OUTPUT || '/tmp/streamio-board-hero-motion-fixture';
const inputs = path.join(output, 'inputs');
fs.mkdirSync(inputs, { recursive: true });
const write = (name, source) => { const target = path.join(inputs, name); fs.writeFileSync(target, source); return target; };
const common = write('common.js', `const React = require('react'); exports.useMediaQuery = () => React.useSyncExternalStore(
    listener => { window.__motionListeners.add(listener); return () => window.__motionListeners.delete(listener); },
    () => window.__reducedMotion, () => false); exports.useTranslation = () => ({ i18n: { language: 'en' } });`);
const components = write('components.js', `const React = require('react'); exports.Button = ({ href, title, children, ...props }) => <a href={href} title={title} {...props}>{children}</a>;`);
const icons = write('icons.js', `const React = require('react'); exports.default = ({ name, ...props }) => <span aria-hidden="true" data-icon={name} {...props} />;`);
const entry = write('entry.js', `const React = require('react'); const { createRoot } = require('react-dom/client'); const { flushSync } = require('react-dom');
const BoardHero = require(${JSON.stringify(path.join(root, 'src/routes/Board/BoardHero.js'))});
const items = [
 { id: 'tt100001', type: 'movie', name: 'Alpha Feature', background: 'https://image.example.invalid/alpha.jpg', description: 'Alpha description' },
 { id: 'tt100002', type: 'series', name: 'Bravo Series', background: 'https://image.example.invalid/bravo.jpg', description: 'Bravo description' },
 { id: 'tt100003', type: 'movie', name: 'Charlie Feature', background: 'https://image.example.invalid/charlie.jpg', description: 'Charlie description' }
];
window.__reducedMotion = false; window.__motionListeners = new Set(); window.__intervals = new Map(); window.__intervalId = 0;
window.setInterval = (fn, ms) => { const id = ++window.__intervalId; window.__intervals.set(id, { fn, ms }); return id; };
window.clearInterval = id => window.__intervals.delete(id);
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__hidden ? 'hidden' : 'visible' });
let rootHandle; const host = document.getElementById('root');
window.__render = (next = items) => flushSync(() => rootHandle.render(React.createElement(BoardHero, { items: next, preserveOrder: true })));
window.__tick = () => flushSync(() => { for (const timer of [...window.__intervals.values()]) timer.fn(); });
window.__setReducedMotion = value => { window.__reducedMotion = value; for (const listener of [...window.__motionListeners]) listener(); };
window.__setHidden = value => { window.__hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
window.__mount = () => { rootHandle = createRoot(host); window.__render([]); window.__ready = true; };
window.__items = items;`);
webpack({ mode: 'development', context: root, devtool: false, entry, output: { path: output, filename: 'fixture.js' }, resolve: {
    extensions: ['.tsx', '.ts', '.js', '.json', '.less'], modules: [path.join(root, 'node_modules'), 'node_modules'],
    alias: { 'react-i18next$': common, 'stremio/common$': common, 'stremio/components$': components, '@stremio/stremio-icons/react$': icons, stremio: path.join(root, 'src') },
}, resolveLoader: { modules: [path.join(root, 'node_modules')] }, module: { rules: [
    { test: /\.js$/, exclude: /node_modules/, use: { loader: 'babel-loader', options: { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] } } },
    { test: /\.less$/, use: [{ loader: MiniCssExtractPlugin.loader, options: { esModule: false } }, { loader: 'css-loader', options: { esModule: false, modules: { localIdentName: '[name]__[local]' } } }, { loader: 'less-loader' }] },
] }, plugins: [new MiniCssExtractPlugin({ filename: 'fixture.css' })], optimization: { minimize: false }, performance: false }, (error, stats) => {
    if (error || stats.hasErrors()) { console.error(error || stats.toString({ all: false, errors: true })); process.exitCode = 1; return; }
    fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>BoardHero motion fixture</title><link rel="stylesheet" href="fixture.css"><style>*{box-sizing:border-box}html,body{margin:0;background:#101018;color:#fff;font:16px Arial}#spacer{height:110vh}#root{min-height:700px;padding:16px;--primary-accent-color:#c02c3e}</style></head><body><div id="spacer"></div><div id="root"></div><script src="fixture.js"></script><script>window.__mount()</script></body></html>');
    console.log(`Mounted BoardHero fixture built at ${output}.`);
});
