// Streamio account viewport fixture, 2026. GPL-2.0; see frontend/LICENSE.md.
// Real component, modal, scale helper, global styles and fonts; synthetic account responses.
const fs = require('node:fs');
const path = require('node:path');
const webpack = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const root = path.resolve(__dirname, '..');
const output = process.env.WORKSPACE_ACCOUNT_FIXTURE_OUTPUT;
if (!output || !path.isAbsolute(output)) throw Error('Set an absolute WORKSPACE_ACCOUNT_FIXTURE_OUTPUT.');
const inputs = path.join(output, 'inputs');
fs.mkdirSync(inputs, { recursive: true });
const write = (name, source) => {
    const target = path.join(inputs, name);
    fs.writeFileSync(target, source, { flag: 'wx' });
    return target;
};
const translation = write('translation.js', "exports.useTranslation = () => ({ i18n: { language: 'en' } });");
const entry = write('entry.js', [
    "const React = require('react');",
    "const { createRoot } = require('react-dom/client');",
    "const { MemoryRouter } = require('react-router-dom');",
    'const WorkspaceAccount = require(' + JSON.stringify(path.join(root, 'src/App/WorkspaceAccount.js')) + ');',
    'const ModalsContainerProvider = require(' + JSON.stringify(path.join(root, 'src/router/ModalsContainerContext/ModalsContainerProvider.js')) + ');',
    'const { default: useWorkspaceAccess } = require(' + JSON.stringify(path.join(root, 'src/common/useWorkspaceAccess.ts')) + ');',
    'const { normalizeInterfaceScale, setInterfaceScale, getInterfaceScale } = require(' + JSON.stringify(path.join(root, 'src/common/interfaceScale.ts')) + ');',
    'require(' + JSON.stringify(path.join(root, 'src/App/styles.less')) + ');',
    "const requestedScale = Number(new URLSearchParams(location.search).get('scale') || 100);",
    "if (normalizeInterfaceScale(requestedScale) !== requestedScale) throw Error('Unsupported fixture interface scale');",
    'setInterfaceScale(requestedScale / 100);',
    'window.__interfaceScale = getInterfaceScale;',
    'function Fixture() {',
    '    const access = useWorkspaceAccess();',
    '    React.useEffect(() => { window.__ready = Boolean(access); }, [access]);',
    '    return <ModalsContainerProvider>',
    '        <button id={"account-fixture-launcher"} type={"button"}',
    '            onClick={() => window.dispatchEvent(new Event("streamio:account-open"))}>Open account</button>',
    '        <WorkspaceAccount />',
    '    </ModalsContainerProvider>;',
    '}',
    'createRoot(document.getElementById("app")).render(<MemoryRouter><Fixture /></MemoryRouter>);',
].join('\n'));
webpack({
    mode: 'development', context: root, devtool: false, entry,
    output: { path: output, filename: 'fixture.js' },
    resolve: {
        extensions: ['.tsx', '.ts', '.js', '.json', '.less'],
        modules: [path.join(root, 'node_modules'), 'node_modules'],
        alias: { 'react-i18next$': translation, stremio: path.join(root, 'src'), 'stremio-router': path.join(root, 'src/router') },
    },
    resolveLoader: { modules: [path.join(root, 'node_modules')] },
    module: { rules: [
        { test: /\.js$/, exclude: /node_modules/, use: { loader: 'babel-loader', options: {
            configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
        } } },
        { test: /\.tsx?$/, exclude: /node_modules/, use: { loader: 'ts-loader', options: { transpileOnly: true } } },
        { test: /\.less$/, use: [
            { loader: MiniCssExtractPlugin.loader, options: { esModule: false } },
            { loader: 'css-loader', options: { esModule: false, url: false, modules: { namedExport: false, localIdentName: '[name]__[local]' } } },
            { loader: 'less-loader', options: { lessOptions: { strictMath: true, ieCompat: false } } },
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
    fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Account viewport fixture</title><link rel="stylesheet" href="fixture.css"><style>#account-fixture-launcher{margin:16px;padding:12px;border:1px solid #777;border-radius:8px;min-height:44px}</style></head><body><div id="app"></div><script src="fixture.js"></script></body></html>', { flag: 'wx' });
    console.log('Built real account component, modal, App styles and interface scale helper.');
});
