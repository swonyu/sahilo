const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Worker: NodeWorker } = require('node:worker_threads');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

const loadSource = (relative, imports, extra = {}) => {
    const filename = path.join(root, 'src', relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText.replaceAll('import.meta.url', JSON.stringify('https://settings-fixture.invalid/createTransport.js'));
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, console, URL, setTimeout, clearTimeout, ...extra,
        require(name) {
            if (Object.hasOwn(imports, name)) return imports[name];
            throw Error('Unexpected dependency/network capability: ' + name);
        },
    }, { filename, timeout: 2000 });
    return module.exports;
};

const createSettingsCore = async ({ workerFile = path.join(__dirname, 'settingsCoreWorker.cjs') } = {}) => {
    const data = new Map(), workers = [], events = [], notices = [], blocked = [], errors = [];
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
    const window = { localStorage: storage, onCoreEvent: event => events.push(event), dispatchEvent: event => notices.push(event), location: { origin: 'https://settings-fixture.invalid' } };
    class Worker {
        constructor() {
            this.node = new NodeWorker(workerFile);
            this.node.setMaxListeners(0);
            this.listeners = new Map(); workers.push(this.node);
            this.node.on('message', message => {
                if (message.fixture === 'blocked-request') blocked.push(message.url);
                if (message.fixture === 'core-error') errors.push(message.args);
            });
        }
        addEventListener(name, fn) { const wrapper = data => fn({ data }); this.listeners.set(fn, wrapper); this.node.on(name, wrapper); }
        removeEventListener(name, fn) { this.node.off(name, this.listeners.get(fn)); this.listeners.delete(fn); }
        postMessage(data) { this.node.postMessage(data); }
    }
    const transport = loadSource('core/createTransport.ts', {
        '@stremio/stremio-core-web/bridge': require('@stremio/stremio-core-web/bridge'),
        './accountStorage': { accountStorage: storage, prepareAccountStorage: async () => {}, isWebsiteAccount: () => false },
        './addonDispatch': require('../../src/core/addonDispatch'),
        './settingsUpdates': require('../../src/core/settingsUpdates'),
        './siteDefaults': {
            SETUP_ERROR: 'Your viewing setup could not be loaded. Retry to load your configured add-ons.',
            preparePrivateAddonProfile: async ({ isManaged }) => {
                if (isManaged()) throw Error('The settings harness must stay on its unmanaged no-site-config path.');
                return { migrated: false };
            },
        },
    }, { window, location: { hash: '#/settings' }, Worker });
    const core = transport.default();
    const close = () => Promise.all(workers.map(worker => worker.terminate()));
    try { await core.init({ appVersion: '5.0.0-beta.43', shellVersion: null }); }
    catch (error) { await close(); throw error; }
    const read = async () => (await core.getState('ctx')).profile;
    const baseline = (await read()).settings;
    const reset = async () => {
        await core.dispatch({ action: 'Ctx', args: { action: 'UpdateSettings', args: { ...baseline } } });
    };
    return { transport: core, read, reset, storage, window, events, notices, blocked, errors, close };
};

module.exports = { createSettingsCore, loadSource };
