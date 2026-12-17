const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useMemo: fn => fn(), useCallback: fn => fn };
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(node.children)] : [];
function load(relative, dependencies = {}, globals = {}) {
    const filename = path.join(__dirname, '../src/routes/Settings', relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, ...globals, require(name) {
        if (name === 'react') return react;
        if (name === 'react-i18next') return { useTranslation: () => ({ t: key => key }) };
        if (name.endsWith('.less')) return {};
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw Error(`Unexpected dependency: ${name}`);
    } }, { filename });
    return module.exports.default;
}
const components = { Group: 'Group', Row: 'Row', RowButton: 'RowButton', LinkRow: 'LinkRow' };

test('managed Settings account shows gateway identity without third-party account or export actions', () => {
    const actions = [], events = [];
    const Account = load('Account/Account.tsx', {
        'stremio/core': { useCore: () => ({ transport: { dispatch: action => actions.push(action) } }) },
        'stremio/common/websiteAvatar': avatar => ({ avatar }), '../components': components, '../getAvatar': () => 'upstream-avatar',
        './CommunitySharing': 'CommunitySharing',
    }, { window: { dispatchEvent: event => events.push(event.type) }, Event });
    for (const workspace of [null, { username: 'fixture-user', avatar: 'fixture-avatar', accountId: 'fixture-account' }]) {
        const tree = Account({ profile: { auth: { user: { email: 'should-not-be-disclosed@example.invalid' } } },
            account: { managed: true, workspace }, dataExport: { start() { throw Error('must not export'); }, loading: false } });
        const all = nodes(tree), buttons = all.filter(n => n.type === 'RowButton');
        assert.equal(buttons.length, 1);assert.equal(buttons[0].props.label, 'Account');
        assert.equal(all.some(n => n.props.href), false);
        assert.doesNotMatch(JSON.stringify(tree), /stremio\.com|strem\.io|should-not-be-disclosed|SIGN_UP|LOG_OUT/);
        assert.match(JSON.stringify(tree), workspace ? /fixture-user/ : /Website account/);
        assert.deepEqual(all.filter(n => n.type === 'CommunitySharing').map(n => n.props.accountId), workspace ? ['fixture-account'] : []);
        buttons[0].props.onClick();
    }
    assert.deepEqual(actions, []);assert.deepEqual(events, ['streamio:account-open', 'streamio:account-open']);
});

test('About reports immutable frontend/upstream provenance even when gateway reports a different release', async () => {
    const notices = [], copies = [];
    const env = { STREAMIO_CHANNEL: 'beta', STREAMIO_VERSION: '1.5.15', VERSION: '5.1.0', COMMIT_HASH: 'a'.repeat(40), UPSTREAM_COMMIT: 'b'.repeat(40) };
    let denied = false;
    const Help = load('Help/Help.tsx', {
        'stremio/common': { usePlatform: () => ({ shell: { state: {} } }), useToast: () => ({ show: message => notices.push(message) }) },
        '../components': components,
    }, { process: { env }, navigator: { clipboard: { writeText: async text => { if (denied) throw Error('denied'); copies.push(text); } } } });
    const tree = Help({ streamingServer: { settings: { type: 'Err' } }, account: { managed: true, workspace: { release: { version: '9.9.9' } } } });
    const all = nodes(tree), values = all.filter(n => n.type === 'Row' && n.props.rowId?.startsWith('v')).map(n => [n.props.label, n.children[0].props.title]);
    assert.deepEqual(values, [['Sahilo release', 'beta 1.5.15'], ['Stremio Web base version', '5.1.0'], ['Sahilo build (Git)', 'a'.repeat(40)], ['Stremio Web upstream commit', 'b'.repeat(40)]]);
    assert.equal(all.some(n => n.props.href === 'https://github.com/swonyu/sahilo'), true);
    assert.equal(all.some(n => n.props.href === `https://github.com/Stremio/stremio-web/tree/${env.UPSTREAM_COMMIT}`), true);
    assert.equal(all.some(n => n.props.href === '/feedback'), true);
    const copy = all.find(n => n.type === 'RowButton' && n.props.label === 'SETTINGS_COPY_DETAILS');
    copy.props.onClick();await new Promise(setImmediate);
    assert.match(copies[0], /Sahilo release: beta 1\.5\.15/);assert.doesNotMatch(copies[0], /9\.9\.9/);assert.equal(notices.at(-1).type, 'success');
    denied = true;copy.props.onClick();await new Promise(setImmediate);assert.equal(notices.at(-1).type, 'error');
});

test('verified upstream provenance stays tied to the imported official commit and version', () => {
    const { validateBaseline, inspectSource } = require('./helpers/sourceProvenance.cjs');
    const original = require('./source-provenance-baseline.json');
    const imported = validateBaseline(require('./upstream-5.1.0-provenance.json'), { repository: 'https://github.com/Stremio/stremio-web' });
    assert.equal(imported.commit, fs.readFileSync(path.join(__dirname, '../SOURCE_COMMIT'), 'utf8').trim());
    assert.equal(imported.release, 'v' + require('../package.json').version);
    const name = 'src/routes/Details/Details.less', notice = imported.files[name].upstreamNotice;
    assert.equal(inspectSource(name, notice, original, [imported]).kind, 'preserved-upstream');
    assert.equal(inspectSource('src/NewMadeUpFile.less', notice, original, [imported]).kind, 'unsupported-claim');
    assert.throws(() => validateBaseline({ ...imported, repository: 'https://example.invalid' }, { repository: imported.repository }));
});

test('Settings hub describes managed browser streaming without a false local-server outage', () => {
    const Hub = load('Hub/Hub.tsx', {
        '@stremio/stremio-icons/react': 'Icon',
        'stremio/common': { languageNames: {}, usePlatform: () => ({ shell: { active: false } }) },
        'stremio/components': { Button: 'Button' }, '../components': { SearchField: 'SearchField' },
        '../constants': { PAGES: { STREAMING: 'streaming' } }, '../AccountRow': 'AccountRow',
        '../isTraktAuthenticated': () => false,
    });
    const props = { groups: [{ id: 'browser', label: 'This browser', pages: [{ id: 'streaming', label: 'Streaming' }] }],
        profile: { settings: {} }, streamingServer: { settings: { type: 'Err' } }, query: '', results: null };
    const managed = JSON.stringify(Hub({ ...props, account: { managed: true, workspace: null } }));
    assert.match(managed, /Browser playback/);
    assert.doesNotMatch(managed, /SERVER_OFFLINE/);
    const native = JSON.stringify(Hub({ ...props, account: { managed: false, workspace: null } }));
    assert.match(native, /SETTINGS_SUMMARY_SERVER_OFFLINE/);
});

test('Settings action rows expose button semantics and Space activation without activating disabled actions', () => {
    const RowButton = load('components/RowButton/RowButton.tsx', {
        classnames: (...names) => names.filter(Boolean).join(' '),
        '@stremio/stremio-icons/react': 'Icon', 'stremio/components': { Button: 'Button' },
    });
    let activated = 0, prevented = 0;
    const action = RowButton({ label: 'Account', onClick: () => activated++ });
    assert.equal(action.props.role, 'button');
    action.props.onKeyDown({ key: ' ', preventDefault: () => prevented++ });
    assert.equal(activated, 1);assert.equal(prevented, 1);
    const disabled = RowButton({ label: 'Disabled', disabled: true, onClick: () => activated++ });
    assert.equal(disabled.props.tabIndex, -1);assert.equal(disabled.props.onClick, undefined);
    disabled.props.onKeyDown({ key: ' ', preventDefault() {} });assert.equal(activated, 1);
    const link = RowButton({ label: 'Feedback', href: '/feedback' });
    assert.equal(link.props.role, undefined);
});
