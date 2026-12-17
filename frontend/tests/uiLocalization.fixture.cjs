// Streamio UI localization additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Build the real owned UI into a loopback-only fixture. All account/provider IO is synthetic.
const fs = require('node:fs');
const path = require('node:path');
const webpack = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const root = path.resolve(__dirname, '..');
const output = process.env.UI_LOCALIZATION_OUTPUT || '/tmp/streamio-ui-localization';
const inputs = path.join(output, 'inputs');
fs.mkdirSync(inputs, { recursive: true });
const write = (name, text) => { const p = path.join(inputs, name); fs.writeFileSync(p, text); return p; };
const common = write('common.js', `const React = require('react');
exports.useCore = () => ({ transport: { dispatch: action => window.__actions.push(action), analytics() {} } });
exports.withCoreSuspender = c => c;
exports.useHorizontalNavGamepadNavigation = () => {};
exports.useFullscreen = () => [false, () => {}, () => {}, null, true];
exports.useGoBack = () => () => window.__actions.push('back');
exports.usePlatform = () => ({ name: 'web' });
exports.useProfile = () => ({ auth: null, settings: { playerType: null, streamingServerWarningDismissed: new Date() } });
exports.isWebsiteAccount = () => true;
exports.Image = ({ alt }) => <span role="img" aria-label={alt} />;
exports.Button = ({ children, href, onClick, ...props }) => React.createElement(href ? 'a' : 'button', { ...props, href, onClick }, children);
exports.MultiselectMenu = () => null;
`);
const profile = write('profile.js', `module.exports = require('./common').useProfile;`);
const workspace = write('workspace.js', `exports.default = () => ({ accountId: 'fixture-account', username: 'Fixture', atlas: new URLSearchParams(location.search).get('viewer') !== '1', release: { label: 'Fixture release' } });`);
const icons = write('icons.js', `const React = require('react'); exports.default = props => <svg className={props.className} aria-hidden="true" viewBox="0 0 24 24"><path d="M7 4l8 8-8 8" fill="none" stroke="currentColor" /></svg>;`);
const modal = write('modal.js', `const React = require('react'); const { createPortal } = require('react-dom'); module.exports = ({ children, autoFocus, ...props }) => createPortal(<div {...props} className={props.className + ' modal-container'}>{children}</div>, document.body);`);
const empty = write('empty.js', `module.exports = () => null; exports.default = () => null;`);
const stream = write('stream.js', `const React = require('react'); module.exports = ({ name }) => <article>{name}</article>; module.exports.Placeholder = () => <i aria-hidden="true" />;`);
const session = write('session.js', `const original = require(${JSON.stringify(path.join(root, 'src/App/assistantSession.js'))}); Object.assign(exports, original);
exports.queryMicPermission = async () => new URLSearchParams(location.search).get('mic') || 'unknown';
exports.createVoiceSession = ({ onChange }) => { let state = { phase: 'idle', message: '', reason: null, metrics: {} }; let active = false;
window.__assistantState = next => { state = { ...state, ...next }; active = state.phase !== 'idle'; onChange(state); };
return { getState: () => state, isActive: () => active, stop: () => { active = false; window.__assistantState({ phase: 'idle', message: original.PHASE_TEXT.idle }); }, prepare: async () => { window.__actions.push('prepare'); return state; } }; };
`);
const vote = write('vote.js', `const original = require(${JSON.stringify(path.join(root, 'src/App/votePolicy.js'))}); Object.assign(exports, original);
exports.shouldOffer = () => ({ offer: true, delayMs: 0 });
exports.createPreviewController = options => original.createPreviewController({ ...options, createAudio: () => ({ play: async () => { if(window.__previewFail) throw Error('synthetic'); }, pause() {}, removeAttribute() {}, load() {} }) });
`);
const pwa = write('pwa.js', `module.exports = () => [false, false];`);
const install = write('install.js', `exports.default = () => null;`);
const playUrl = write('playUrl.js', `exports.default = () => ({ handlePlayUrl: async () => false });`);
const toast = write('toast.js', `module.exports = () => ({ show: value => window.__actions.push(value) });`);
const streaming = write('streaming.js', `module.exports = () => ({ settings: { type: 'Ready' } });`);
const entry = path.join(root, 'tests/fixtures/uiLocalization.entry.js');
const alias = { stremio: path.join(root, 'src'),
    'stremio/core$': common, 'stremio/common$': common, 'stremio/core/accountStorage$': common,
    'stremio/common/CoreSuspender$': common, 'stremio/components$': common,
    'stremio/common/useWorkspaceAccess$': workspace, 'stremio/common/useProfile$': profile,
    'stremio/services/GamepadNavigation$': common, 'stremio/common/Fullscreen$': common,
    'stremio-router$': common, 'stremio-router/toPath$': write('toPath.js', `exports.default = value => value;`),
    'stremio/common/usePWA$': pwa, 'stremio/common/useInstallPrompt$': install,
    'stremio/common/usePlayUrl$': playUrl, 'stremio/common/Toast/useToast$': toast,
    'stremio/common/useStreamingServer$': streaming, '@stremio/stremio-icons/react$': icons,
    'stremio/router/Modal$': modal,
    [path.join(root, 'src/App/assistantSession.js')]: session,
};
// Request aliases avoid rewriting the real controller imported by each fixture adapter.
alias['./assistantSession$'] = session; delete alias[path.join(root, 'src/App/assistantSession.js')];
alias['./votePolicy$'] = vote; alias['./SearchBar$'] = empty; alias['./NavMenu$'] = empty;
alias['./Stream$'] = stream; alias['../EpisodePicker$'] = install;
delete alias.stremio; alias.stremio = path.join(root, 'src'); alias['/assets'] = path.join(root, 'assets');
webpack({ mode: 'development', devtool: false, context: root, entry, output: { path: output, filename: 'fixture.js' },
    resolve: { extensions: ['.js', '.tsx', '.ts', '.json', '.less'], modules: [path.join(root, 'node_modules'), 'node_modules'], alias },
    resolveLoader: { modules: [path.join(root, 'node_modules')] },
    module: { rules: [
        { test: /\.js$/, exclude: /node_modules/, use: { loader: 'babel-loader', options: { babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')] } } },
        { test: /\.tsx?$/, use: { loader: 'ts-loader', options: { transpileOnly: true, configFile: path.join(root, 'tsconfig.json') } } },
        { test: /\.less$/, use: [{ loader: MiniCssExtractPlugin.loader, options: { esModule: false } }, { loader: 'css-loader', options: { esModule: false, importLoaders: 1, modules: { localIdentName: '[name]__[local]' } } }, { loader: 'less-loader', options: { lessOptions: { javascriptEnabled: true } } }] },
        { test: /\.png$/, type: 'asset/inline' },
    ] }, plugins: [new MiniCssExtractPlugin({ filename: 'fixture.css' })], performance: false }, (error, stats) => {
    if (error || stats.hasErrors()) { console.error(error || stats.toString({ all: false, errors: true })); process.exitCode = 1; return; }
    fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="fixture.css"><style>*{box-sizing:border-box}html,body,#root{width:100%;height:100%;margin:0}.modal-container{position:fixed;inset:0;z-index:10000}body{font:16px Arial,sans-serif;background:#101018;color:#fff;--horizontal-nav-bar-size:4rem;--primary-foreground-color:#fff;--primary-accent-color:#ff8f86}a{color:inherit}#root>div{max-width:100%}</style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');
    console.log('Built synthetic UI fixture:', output);
});
