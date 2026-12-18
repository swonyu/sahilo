const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(relative, mocks = {}) {
    const filename = path.resolve(__dirname, '../src', relative);
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
        reportDiagnostics: true, fileName: filename,
    });
    assert.equal(result.diagnostics.filter((entry) => entry.category === ts.DiagnosticCategory.Error).length, 0);
    const module = { exports: {} };
    vm.runInNewContext(result.outputText, { module, exports: module.exports, Buffer, TextDecoder,
        require(name) {
            if (Object.hasOwn(mocks, name)) return mocks[name];
            if (name === './utils') return load('common/FileDrop/utils.ts');
            if (name === 'stremio/common/CONSTANTS') return require('../src/common/CONSTANTS');
            if (name === './styles.less') return {};
            return require(name);
        },
    }, { filename });
    return module.exports;
}

const { createFileDropReader } = load('common/FileDrop/FileDrop.tsx');
const MIB = 1024 * 1024;
const payload = () => new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\nOriginal fixture').buffer;
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
function harness(options = {}) {
    const received = [], errors = [], observer = [];
    const subscription = { type: 'application/x-subrip', listener: (...args) => received.push(args),
        options: { maxBytes: 2 * MIB, onError: (reason) => errors.push(reason), ...options } };
    let subscriptions = [subscription, { type: '*', listener: (...args) => observer.push(args) }];
    return { reader: createFileDropReader(() => subscriptions), subscription, received, errors, observer,
        replace: (value) => { subscriptions = value; } };
}
function file(overrides = {}) {
    const calls = { full: 0, headers: [] };
    return { calls, value: { name: 'fixture.srt', type: 'application/x-subrip', size: 48,
        arrayBuffer: async () => { calls.full += 1; return payload(); },
        slice: (start, end) => { calls.headers.push([start, end]); return { arrayBuffer: async () => payload().slice(start, end) }; },
        ...overrides } };
}

test('subtitle limit rejects before the full read and preserves other file-type limits', async () => {
    const h = harness();
    const oversized = file({ size: 2 * MIB + 1 });
    await h.reader.read(oversized.value);
    assert.equal(oversized.calls.full, 0);
    assert.deepEqual(h.errors, ['too-large']);
    assert.equal(h.received.length, 0);
    const torrent = { type: 'application/x-bittorrent', listener: () => h.received.push('torrent') };
    h.replace([h.subscription, torrent]);
    const allowedTorrent = file({ type: 'application/x-bittorrent', size: 3 * MIB });
    await h.reader.read(allowedTorrent.value);
    assert.deepEqual(h.received, ['torrent']);
    assert.equal(allowedTorrent.calls.full, 1);
    const tooLargeTorrent = file({ type: 'application/x-bittorrent', size: 16 * MIB + 1 });
    await h.reader.read(tooLargeTorrent.value);
    assert.equal(tooLargeTorrent.calls.full, 0);
});

test('unknown MIME is identified from a bounded header before enforcing the subtitle limit', async () => {
    const h = harness();
    const input = file({ type: '', size: 5 * MIB });
    await h.reader.read(input.value);
    assert.deepEqual(input.calls.headers, [[0, 64]]);
    assert.equal(input.calls.full, 0);
    assert.deepEqual(h.errors, ['too-large']);
});

test('actual returned bytes are bounded even when declared size is misleading', async () => {
    const h = harness();
    await h.reader.read(file({ arrayBuffer: async () => new ArrayBuffer(2 * MIB + 1) }).value);
    assert.deepEqual(h.errors, ['too-large']);
    assert.equal(h.received.length, 0);
    assert.equal(h.observer.length, 0);
});

test('read rejection is visible, does not invoke the consumer, and a new read can succeed', async () => {
    const h = harness();
    await h.reader.read(file({ arrayBuffer: async () => { throw Error('fixture'); } }).value);
    assert.deepEqual(h.errors, ['read-failed']);
    assert.equal(h.received.length, 0);
    await h.reader.read(file().value);
    assert.equal(h.received.length, 1);
    assert.equal(h.observer[0][2], true);
});

test('late read cannot reach an unmounted or replacement registration, including the same callback', async () => {
    for (const replace of [false, true]) {
        const h = harness();
        const pending = deferred();
        const operation = h.reader.read(file({ arrayBuffer: () => pending.promise }).value);
        h.replace(replace ? [{ ...h.subscription }] : []);
        pending.resolve(payload());
        await operation;
        assert.equal(h.received.length, 0);
        assert.equal(h.observer.length, 0);
    }
});

test('newer import wins out of order and obsolete failures stay silent', async () => {
    for (const rejectOld of [false, true]) {
        const h = harness();
        const pending = deferred();
        const old = h.reader.read(file({ name: 'old.srt', arrayBuffer: () => pending.promise }).value);
        await h.reader.read(file({ name: 'new.srt' }).value);
        if (rejectOld) {
            pending.reject(Error('old'));
        } else {
            pending.resolve(payload());
        }
        await old;
        assert.deepEqual(h.received.map(([item]) => item.name), ['new.srt']);
        assert.deepEqual(h.errors, []);
    }
});

test('explicit reader cancellation and consumer selection cancellation suppress stale reads', async () => {
    for (const cancelReader of [false, true]) {
        let active = true;
        const h = harness({ captureReadGuard: () => () => active });
        const pending = deferred();
        const operation = h.reader.read(file({ arrayBuffer: () => pending.promise }).value);
        if (cancelReader) {
            h.reader.cancel();
        } else {
            active = false;
        }
        pending.resolve(payload());
        await operation;
        assert.equal(h.received.length, 0);
    }
});

test('cancellation while sniffing does not start a full read for a wildcard observer', async () => {
    let active = true;
    const h = harness({ captureReadGuard: () => () => active });
    const pending = deferred();
    const input = file({ type: '', slice: () => ({ arrayBuffer: () => pending.promise }) });
    const operation = h.reader.read(input.value);
    active = false;
    pending.resolve(payload());
    await operation;
    assert.equal(input.calls.full, 0);
    assert.equal(h.observer.length, 0);
});

test('listener hook forwards bounded options and cleans up exact registrations', () => {
    const calls = [], effects = [];
    const on = (...args) => calls.push(['on', ...args]), off = (...args) => calls.push(['off', ...args]);
    const hook = load('common/FileDrop/useFileDropListener.ts', {
        react: { useEffect: (effect) => effects.push(effect) }, './FileDrop': { useFileDrop: () => ({ on, off }) },
    }).default;
    const listener = () => {}, options = { maxBytes: 7 };
    hook(['text/vtt'], listener, options);
    const cleanup = effects[0](); cleanup();
    assert.deepEqual(calls, [['on', 'text/vtt', listener, options], ['off', 'text/vtt', listener]]);
});

test('actual Files accept empty/generic MIME SRT and VTT using their bounded signatures', async () => {
    for (const [name, text, type] of [
        ['fixture.srt', '1\n00:00:00,000 --> 00:00:01,000\nOriginal', ''],
        ['fixture.vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\nOriginal', ''],
        ['fixture.srt', '1\r\n00:00:00,000 --> 00:00:01,000\r\nOriginal', 'text/plain'],
        ['fixture.vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\nOriginal', 'application/octet-stream'],
    ]) {
        const h = harness();
        h.replace([h.subscription, { ...h.subscription, type: 'text/vtt' }]);
        await h.reader.read(new File([text], name, { type }));
        assert.equal(h.received.length, 1, `${name}: ${type}`);
        assert.equal(new TextDecoder().decode(h.received[0][1]), text);
    }
});

test('bounded sniffing accepts Unicode subtitle headers across generic MIME types', async () => {
    const cues = {
        srt: '1\r\n00:00:00,000 --> 00:00:01,000\r\nمرحبا 123 (ABC)',
        vtt: 'WEBVTT\r\n\r\n00:00.000 --> 00:01.000\r\nمرحبا 123 (ABC)',
    };
    for (const [ext, text] of Object.entries(cues)) {
        const le = Buffer.from(text, 'utf16le');
        const be = Buffer.from(le).swap16();
        for (const [encoding, bytes] of [
            ['UTF-8 BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)])],
            ['UTF-16 LE BOM', Buffer.concat([Buffer.from([0xff, 0xfe]), le])],
            ['UTF-16 BE BOM', Buffer.concat([Buffer.from([0xfe, 0xff]), be])],
            ['UTF-16 LE', le], ['UTF-16 BE', be],
        ]) for (const type of ['', 'text/plain', 'application/octet-stream']) {
            const h = harness();
            h.replace([h.subscription, { ...h.subscription, type: 'text/vtt' }]);
            await h.reader.read(new File([bytes], `fixture.${ext}`, { type }));
            assert.equal(h.received.length, 1, `${ext}: ${encoding}, ${type}`);
            assert.deepEqual(Buffer.from(h.received[0][1]), bytes);
        }
    }
});

test('a BOM or interleaved NUL bytes alone never triggers a full subtitle read', async () => {
    for (const bytes of [
        Buffer.from([0xff, 0xfe, 0, 1, 0, 2]),
        Buffer.from('1\nNot a timestamp', 'utf16le'),
        Buffer.from('WEBVTTx\nNot captions', 'utf16le'),
        Buffer.from([0xef, 0xbb, 0xbf, 0, 1]),
    ]) {
        const h = harness();
        h.replace([h.subscription, { ...h.subscription, type: 'text/vtt' }]);
        const input = new File([bytes], 'fixture.srt', { type: 'text/plain' });
        input.arrayBuffer = async () => assert.fail('unrecognized header must not trigger a full read');
        await h.reader.read(input);
        assert.equal(h.received.length, 0);
        assert.deepEqual(h.errors, []);
    }
});

test('a UTF-16 SRT timing line may continue beyond the bounded header', async () => {
    const text = '12345\r\n00:00:00,000   -->   00:00:01,000\r\nمرحبا 123';
    const le = Buffer.from(text, 'utf16le');
    const be = Buffer.from(le).swap16();
    for (const bytes of [le, be, Buffer.concat([Buffer.from([0xff, 0xfe]), le]), Buffer.concat([Buffer.from([0xfe, 0xff]), be])]) {
        const h = harness();
        await h.reader.read(new File([bytes], 'excerpt.srt', { type: 'text/plain' }));
        assert.equal(h.received.length, 1);
        assert.deepEqual(Buffer.from(h.received[0][1]), bytes);
    }
});

test('actual oversized generic-MIME subtitle is rejected without full allocation or wildcard delivery', async () => {
    const h = harness();
    const input = new File(['1\n', new Uint8Array(3 * MIB)], 'fixture.srt', { type: 'text/plain' });
    input.arrayBuffer = async () => assert.fail('must only read the bounded slice');
    await h.reader.read(input);
    assert.deepEqual(h.errors, ['too-large']);
    assert.equal(h.received.length, 0);
    assert.equal(h.observer.length, 0);
});

test('unsupported Files notify wildcard once with only a header, never a full payload or typed delivery', async () => {
    for (const type of ['', 'text/plain', 'application/octet-stream', 'image/png']) {
        const h = harness();
        const input = new File(['Not a supported subtitle or torrent', new Uint8Array(20 * MIB)], 'fixture.bin', { type });
        input.arrayBuffer = async () => assert.fail('unsupported full file must not be read');
        await h.reader.read(input);
        assert.equal(h.received.length, 0);
        assert.equal(h.observer.length, 1);
        assert.equal(h.observer[0][1].byteLength, 64);
        assert.equal(h.observer[0][2], false);
        assert.deepEqual(h.errors, []);
    }
});

test('actual generic-MIME torrent keeps its separate allowance without reaching subtitle listeners', async () => {
    const h = harness(), torrents = [];
    h.replace([h.subscription, { type: 'application/x-bittorrent', listener: (input) => torrents.push(input.name) }]);
    const input = new File(['d', new Uint8Array(3 * MIB)], 'original-fixture.torrent', { type: 'application/octet-stream' });
    await h.reader.read(input);
    assert.deepEqual(torrents, ['original-fixture.torrent']);
    assert.deepEqual(h.received, []);
    assert.deepEqual(h.errors, []);
});

function shellDropHarness() {
    const notices = [], pending = [], wildcard = [], subscriptions = [];
    const noop = () => {};
    const shell = { on: noop, off: noop, send: noop, state: { initialized: false } };
    const Component = load('App/ShellOpenHandler.ts', {
        react: { useCallback: (fn) => fn, useMemo: (fn) => fn(), useEffect: noop,
            useRef: (value) => ({ current: value }), useState: () => [null, (value) => pending.push(value)] },
        'react-router': { useLocation: () => ({ pathname: '/' }), useNavigate: () => noop },
        'stremio-router': { navigateToRoute: noop },
        'stremio/common': { CONSTANTS: require('../src/common/CONSTANTS'), usePlatform: () => ({ shell }), withCoreSuspender: (value) => value,
            useFileDropListener: (types, listener, options) => types.forEach((type) => subscriptions.push({ type, listener, options })) },
        'stremio/common/useStreamingServer': () => ({ settings: null }),
        'stremio/common/Toast/useToast': () => ({ show: (value) => notices.push(value) }),
        'stremio/common/useTorrent': () => ({ createTorrent: () => assert.fail('no torrent engine in this fixture') }),
    }).default;
    Component();
    subscriptions.push({ type: '*', listener: (...args) => wildcard.push(args) });
    return { reader: createFileDropReader(() => subscriptions), notices, pending, wildcard,
        unmount: () => { subscriptions.length = 0; } };
}

test('actual ShellOpenHandler reports oversized exact and sniffed torrents before any full read', async () => {
    for (const type of ['application/x-bittorrent', '', 'application/octet-stream']) {
        const h = shellDropHarness();
        const input = new File(['d', new Uint8Array(16 * MIB)], 'original-fixture.torrent', { type });
        let fullReads = 0;
        input.arrayBuffer = async () => { fullReads += 1; return new ArrayBuffer(0); };
        await h.reader.read(input);
        assert.equal(fullReads, 0, type);
        assert.equal(h.pending.length, 0);
        assert.equal(h.wildcard.length, 0);
        assert.equal(h.notices.length, 1);
        assert.equal(h.notices[0].type, 'error');
        assert.equal(h.notices[0].title, 'Torrent file must be between 1 byte and 16 MiB.');
    }
});

test('actual ShellOpenHandler reports a read failure without queuing data and allows a later retry', async () => {
    const h = shellDropHarness();
    const input = new File(['de'], 'original-fixture.torrent', { type: 'application/x-bittorrent' });
    input.arrayBuffer = async () => { throw Error('original fixture read rejection'); };
    await h.reader.read(input);
    assert.equal(h.pending.length, 0);
    assert.equal(h.wildcard.length, 0);
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].title, 'Torrent file could not be read. Try choosing it again.');
    await h.reader.read(new File(['de'], 'original-fixture.torrent', { type: 'application/x-bittorrent' }));
    assert.equal(h.pending.length, 1);
    assert.deepEqual(Array.from(h.pending[0]), [100, 101]);
    assert.equal(h.notices.length, 1);
});

test('actual ShellOpenHandler retains its empty-file feedback', async () => {
    const h = shellDropHarness();
    await h.reader.read(new File([], 'original-fixture.torrent', { type: 'application/x-bittorrent' }));
    assert.equal(h.pending.length, 0);
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].title, 'Torrent file must be between 1 byte and 16 MiB.');
});

test('actual ShellOpenHandler reports a failed generic-MIME header read without a full allocation', async () => {
    for (const type of ['', 'application/octet-stream']) {
        const h = shellDropHarness();
        const input = new File(['de'], 'original-fixture.torrent', { type });
        let fullReads = 0;
        input.arrayBuffer = async () => { fullReads += 1; return new ArrayBuffer(0); };
        input.slice = () => ({ arrayBuffer: async () => { throw Error('fixture header rejection'); } });
        await h.reader.read(input);
        assert.equal(fullReads, 0);
        assert.equal(h.pending.length, 0);
        assert.equal(h.notices.length, 1);
        assert.equal(h.notices[0].title, 'Torrent file could not be read. Try choosing it again.');
    }
});

test('actual ShellOpenHandler keeps obsolete and unmounted read failures silent', async () => {
    for (const unmount of [false, true]) {
        const h = shellDropHarness(), pending = deferred();
        const input = new File(['de'], 'old-fixture.torrent', { type: 'application/x-bittorrent' });
        input.arrayBuffer = () => pending.promise;
        const operation = h.reader.read(input);
        if (unmount) h.unmount();
        else await h.reader.read(new File(['de'], 'new-fixture.torrent', { type: 'application/x-bittorrent' }));
        pending.reject(Error('obsolete fixture read rejection'));
        await operation;
        assert.equal(h.notices.length, 0);
        assert.equal(h.pending.length, unmount ? 0 : 1);
    }
});


test('explicit subtitle selection scopes the shared reader to that listener, excluding torrent and wildcard consumers', async () => {
    const h = harness();
    const unrelated = [];
    h.replace([h.subscription, { type: 'application/x-bittorrent', listener: () => unrelated.push('torrent') },
        { type: '*', listener: () => unrelated.push('wildcard') }]);
    await h.reader.read(file().value, h.subscription.listener);
    assert.equal(h.received.length, 1);
    assert.deepEqual(unrelated, []);
    const torrent = file({ name: 'other.torrent', type: 'application/x-bittorrent' });
    const accepted = await h.reader.read(torrent.value, h.subscription.listener);
    assert.equal(accepted, false);
    assert.equal(torrent.calls.full, 0);
    assert.deepEqual(unrelated, []);
});

test('file picker and drop share one latest-read owner', async () => {
    for (const scopedFirst of [false, true]) {
        const h = harness(), pending = deferred();
        const old = h.reader.read(file({ name: 'old.srt', arrayBuffer: () => pending.promise }).value,
            scopedFirst ? h.subscription.listener : undefined);
        await h.reader.read(file({ name: 'new.srt' }).value,
            scopedFirst ? undefined : h.subscription.listener);
        pending.resolve(payload()); await old;
        assert.deepEqual(h.received.map(([item]) => item.name), ['new.srt']);
    }
});

test('stale scoped listeners neither dispatch nor report unsupported errors after replacement', async () => {
    const h = harness(), oldListener = h.subscription.listener;
    h.replace([{ ...h.subscription, listener: () => assert.fail('No substitute consumer') }]);
    await h.reader.read(file().value, oldListener);
    assert.equal(h.received.length, 0);
    assert.deepEqual(h.errors, []);
});
