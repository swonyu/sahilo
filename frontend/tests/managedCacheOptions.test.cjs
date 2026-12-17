const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');

const MIB = 1024 * 1024;
const LIMIT = 512 * MIB;
const REMOTE_CHOICES = [0, 2147483648, 5368709120, 10737418240, 53687091200, 107374182400, 214748364800, null];
function controls(overrides = {}) {
    const calls = [];
    const settings = { appPath: '/owned/.local/default/streaming-service/app',
        cacheRoot: '/owned/.local/default/streaming-service/cache', cacheSize: LIMIT,
        remoteHttps: '', serverVersion: 'fixture', transcodeProfile: null,
        btDownloadSpeedHardLimit: 3670016, btDownloadSpeedSoftLimit: 2621440,
        btHandshakeTimeout: 20000, btMaxConnections: 55, btMinPeersForStable: 5,
        btRequestTimeout: 4000, ...overrides };
    const useOptions = loadActualModule('routes/Settings/Streaming/useStreamingOptions.ts', {
        react: { useMemo: (make) => make() },
        'stremio/core': { useCore: () => ({ transport: { dispatch: (value) => calls.push(value) } }) },
        './useCacheLocation': () => ({ select: null, error: null, busy: false }),
    }).default;
    const result = useOptions({ settings: { type: 'Ready', content: settings },
        networkInfo: null, deviceInfo: null, remoteUrl: '' });
    return { menu: result.cacheSizeSelect, calls, settings };
}
const values = (menu) => Array.from(menu.options, (option) => JSON.parse(option.value));

test('managed local cache offers its actual 512 MiB value and no unsupported large choices', () => {
    const { menu } = controls();
    assert.deepEqual(values(menu), [0, LIMIT]);
    assert.equal(menu.value, JSON.stringify(LIMIT));
    assert.equal(menu.title(), '512 MiB');
    assert.equal(menu.options.find((option) => option.value === menu.value).label, '512 MiB');
});

test('managed profiles preserve a smaller accepted current cache value without rounding bytes', () => {
    for (const size of [1, 128 * MIB, 256 * MIB + 1, LIMIT - 1]) {
        const { menu, calls } = controls({ cacheSize: size });
        assert.deepEqual(values(menu), [0, size, LIMIT]);
        menu.onSelect(JSON.stringify(size));
        assert.equal(calls[0].args.args.cacheSize, size);
    }
    const zero = controls({ cacheSize: 0 }).menu;
    assert.deepEqual(values(zero), [0, LIMIT]);
    assert.equal(zero.title(), 'No caching');
});

test('cache selection rejects malformed and unavailable choices without dispatch', () => {
    const { menu, calls } = controls();
    for (const value of ['not-json', 'true', 'null', '{}', '[]', '-1', '1', '536870913', '2147483648', '"536870912"']) {
        assert.doesNotThrow(() => menu.onSelect(value));
    }
    assert.equal(calls.length, 0);
});

test('accepted local selections preserve all other settings and the input object', () => {
    const { menu, calls, settings } = controls();
    const before = JSON.stringify(settings);
    for (const size of [0, LIMIT]) {
        menu.onSelect(JSON.stringify(size));
        const action = calls.at(-1);
        assert.equal(action.action, 'StreamingServer');
        assert.equal(action.args.action, 'UpdateSettings');
        assert.deepEqual(JSON.parse(JSON.stringify(action.args.args)), { ...settings, cacheSize: size });
    }
    assert.equal(JSON.stringify(settings), before);
});

test('other streaming servers retain all their existing cache choices', () => {
    for (const overrides of [
        { appPath: '/external/app', cacheRoot: '/external/cache' },
        { appPath: '/owned/.local/default/streaming-service/app', cacheRoot: '/different/cache' },
        { appPath: '/owned/.local/Bad-Profile/streaming-service/app', cacheRoot: '/owned/.local/Bad-Profile/streaming-service/cache' },
        { appPath: undefined },
    ]) {
        const { menu, calls } = controls(overrides);
        assert.deepEqual(values(menu), REMOTE_CHOICES);
        for (const size of REMOTE_CHOICES) {
            menu.onSelect(JSON.stringify(size));
            assert.equal(calls.at(-1).args.args.cacheSize, size);
        }
    }
});

test('actual local launcher accepts every offered managed size and still rejects unsupported sizes', async () => {
    const { createLocalStreamingStarter } = await import(pathToFileURL(path.resolve(__dirname, '../../tools/local-streaming.mjs')).href);
    const ownedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-cache-contract-'));
    let validationAccepted = 0;
    try {
        const data = path.join(ownedRoot, '.local', 'default');
        const app = path.join(data, 'streaming-service', 'app');
        const cache = path.join(data, 'streaming-service', 'cache');
        await fs.mkdir(app, { recursive: true, mode: 0o700 });
        await fs.mkdir(cache, { recursive: true, mode: 0o700 });
        const { menu } = controls({ appPath: app, cacheRoot: cache, cacheSize: 256 * MIB });
        const accepted = values(menu);
        for (const cacheSize of [...accepted, -1, LIMIT + 1, 2 * 1024 * MIB, null]) {
            await fs.writeFile(path.join(app, 'server-settings.json'), JSON.stringify({
                appPath: app, cacheRoot: cache, cacheRootVersion: 1, cacheRootsToClean: [], cacheSize,
                localAddonEnabled: false, proxyStreamsEnabled: false, remoteHttps: '',
            }), { mode: 0o600 });
            const starter = createLocalStreamingStarter({
                inspectBundle: async () => ({ node: 'not-executed', server: 'not-executed' }),
                checkPort: async () => {},
                spawnChild: () => {
                    validationAccepted += 1;
                    const error = new Error('Validation passed; no child is started');
                    error.code = 'OWNED_NO_SPAWN';
                    throw error;
                },
            });
            await assert.rejects(starter({ data }), (error) => accepted.includes(cacheSize)
                ? error.code === 'OWNED_NO_SPAWN'
                : error.code !== 'OWNED_NO_SPAWN' && /isolated cache and privacy/.test(error.message));
        }
        assert.equal(validationAccepted, accepted.length);
    } finally {
        await fs.rm(ownedRoot, { recursive: true, force: true });
    }
});
