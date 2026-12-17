const test = require('node:test');
const assert = require('node:assert/strict');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');

const constants = { 'stremio/common/CONSTANTS': require('../src/common/CONSTANTS') };
const { createFileDropReader } = loadActualModule('common/FileDrop/FileDrop.tsx', {
    ...constants, './utils': loadActualModule('common/FileDrop/utils.ts', constants),
});
const converter = require('@stremio/stremio-video/src/withHTMLSubtitles/subtitlesConverter');
const MIB = 1024 * 1024;
const cue = (index) => index + '\n00:00:01,000 --> 00:00:02,000\nOwned local cue\n';
const bytes = (text) => new TextEncoder().encode(text).buffer;
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

function harness() {
    const received = [], errors = [], unrelated = [];
    let active = true;
    const listener = (file, buffer) => received.push({ file, buffer });
    const subscription = { type: 'application/x-subrip', listener, options: {
        maxBytes: 2 * MIB, onError: (reason) => errors.push(reason), captureReadGuard: () => () => active,
    } };
    let subscriptions = [subscription,
        { type: '*', listener: () => unrelated.push('wildcard') },
        { type: 'application/x-bittorrent', listener: () => unrelated.push('torrent') },
    ];
    return { reader: createFileDropReader(() => subscriptions), listener, subscription, received, errors, unrelated,
        deactivate: () => { active = false; }, replace: (value) => { subscriptions = value; } };
}

function input(text = cue(2), overrides = {}) {
    const calls = { full: 0, header: [] };
    return { calls, file: { name: 'owned.srt', type: 'text/plain', size: Buffer.byteLength(text),
        slice: (start, end) => {
            calls.header.push([start, end]);
            return { arrayBuffer: async () => bytes(text).slice(start, end) };
        },
        arrayBuffer: async () => { calls.full += 1; return bytes(text); },
        ...overrides,
    } };
}

for (const index of [1, 2, 10]) {
    for (const mime of ['', 'text/plain', 'application/x-subrip', 'text/srt']) {
        for (const bom of [false, true]) {
            test('SRT cue ' + index + ' is admitted with ' + (mime || 'empty MIME') + ' and BOM=' + bom, async () => {
                const text = cue(index), h = harness();
                assert.ok(converter.convert(text).includes('00:00:01.000 --> 00:00:02.000\nOwned local cue'),
                    'the pinned subtitle engine supports this SRT input');
                const source = new File([(bom ? '\ufeff' : '') + text], 'owned.srt', { type: mime });
                const result = await h.reader.read(source, h.listener);
                assert.notEqual(result, false, 'a supported subtitle must reach the selected consumer');
                assert.equal(h.received.length, 1);
                assert.equal(h.received[0].file, source);
                assert.deepEqual(h.errors, []);
                assert.deepEqual(h.unrelated, [], 'a selected import must not reach unrelated consumers');
            });
        }
    }
}

test('generic MIME and text/srt reject malformed headers after at most 64 bytes', async () => {
    const malformed = ['', 'An ordinary text document', '2\nNot a timestamp',
        '10\n00:00:01,00 --> 00:00:02,000\nCue', '2\n00:00:01,000 -> 00:00:02,000\nCue',
        '2\n00:00:01,000 --> nonsense\nCue', '<html>ordinary</html>'];
    for (const text of malformed) {
        for (const type of ['', 'text/plain', 'application/octet-stream', 'text/srt']) {
            const h = harness(), source = input(text, { type });
            assert.equal(await h.reader.read(source.file, h.listener), false);
            assert.equal(source.calls.full, 0);
            assert.deepEqual(source.calls.header, [[0, 64]]);
            assert.equal(h.received.length, 0);
            assert.deepEqual(h.errors, []);
            assert.deepEqual(h.unrelated, []);
        }
    }
});

test('text/srt strictly validates timestamps and never dispatches another format as SRT', async () => {
    for (const text of ['1\nNot a timestamp', '1\n00:00:01,000 --> nonsense\nCue', 'de',
        'WEBVTT\n\n00:00.000 --> 00:01.000\nCue']) {
        for (const selected of [true, false]) {
            const h = harness(), source = input(text, { type: 'text/srt' });
            await h.reader.read(source.file, selected ? h.listener : undefined);
            assert.equal(source.calls.full, 0);
            assert.equal(h.received.length, 0);
            assert.equal(h.unrelated.filter((name) => name === 'torrent').length, 0);
            assert.deepEqual(h.errors, []);
        }
    }
});

test('arbitrary MIME types do not become subtitle aliases even with valid SRT bytes', async () => {
    for (const type of ['image/png', 'application/json', 'video/mp4', 'application/x-bittorrent']) {
        const h = harness(), source = input(cue(2), { type });
        assert.equal(await h.reader.read(source.file, h.listener), false);
        assert.equal(source.calls.full, 0);
        assert.equal(h.received.length, 0);
        assert.deepEqual(h.errors, []);
        assert.deepEqual(h.unrelated, []);
    }
});

test('newly recognized SRT variants enforce 2 MiB before full allocation', async () => {
    for (const type of ['', 'text/plain', 'application/octet-stream', 'text/srt']) {
        const h = harness(), source = input(cue(2), { type, size: 2 * MIB + 1 });
        await h.reader.read(source.file, h.listener);
        assert.deepEqual(source.calls.header, [[0, 64]]);
        assert.equal(source.calls.full, 0);
        assert.deepEqual(h.errors, ['too-large']);
        assert.equal(h.received.length, 0);
        assert.deepEqual(h.unrelated, []);
    }
});

test('newly recognized SRT allows exact 2 MiB but rejects an oversized actual read', async () => {
    const h = harness();
    const source = new File([cue(10), ' '.repeat(2 * MIB - Buffer.byteLength(cue(10)))],
        'owned.srt', { type: '' });
    await h.reader.read(source, h.listener);
    assert.equal(h.received.length, 1);
    assert.equal(h.received[0].buffer.byteLength, 2 * MIB);
    await h.reader.read(input(cue(10), { arrayBuffer: async () => new ArrayBuffer(2 * MIB + 1) }).file, h.listener);
    assert.equal(h.received.length, 1);
    assert.deepEqual(h.errors, ['too-large']);
    assert.deepEqual(h.unrelated, []);
});

for (const phase of ['header', 'body']) {
    for (const invalidation of ['account-or-source', 'replace-registration', 'reader-cancel']) {
        test('new SRT ' + phase + ' read stays silent after ' + invalidation, async () => {
            const h = harness(), pending = deferred(), source = input(cue(2));
            if (phase === 'header') {
                source.file.slice = (start, end) => {
                    source.calls.header.push([start, end]);
                    return { arrayBuffer: () => pending.promise };
                };
            } else {
                source.file.arrayBuffer = () => { source.calls.full += 1; return pending.promise; };
            }
            const operation = h.reader.read(source.file, h.listener);
            if (phase === 'body') {
                await new Promise(setImmediate);
                assert.equal(source.calls.full, 1, 'the valid header must start a full read before cancellation');
            }
            if (invalidation === 'account-or-source') h.deactivate();
            else if (invalidation === 'replace-registration') h.replace([{ ...h.subscription }]);
            else h.reader.cancel();
            pending.resolve(bytes(cue(2)).slice(0, phase === 'header' ? 64 : undefined));
            await operation;
            assert.equal(h.received.length, 0);
            assert.deepEqual(h.errors, []);
            assert.deepEqual(h.unrelated, []);
            assert.equal(source.calls.full, phase === 'header' ? 0 : 1);
        });
    }
}

test('newer SRT import owns dispatch and an older rejection cannot show an error', async () => {
    const h = harness(), pending = deferred(), old = input(cue(2));
    old.file.arrayBuffer = () => { old.calls.full += 1; return pending.promise; };
    const operation = h.reader.read(old.file, h.listener);
    await new Promise(setImmediate);
    assert.equal(old.calls.full, 1);
    await h.reader.read(new File([cue(10)], 'new.srt', { type: 'text/plain' }), h.listener);
    pending.reject(Error('obsolete fixture read'));
    await operation;
    assert.equal(h.received.length, 1);
    assert.equal(h.received[0].file.name, 'new.srt');
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.unrelated, []);
});

test('new SRT header and full-read failures retain feedback and allow retry', async () => {
    for (const phase of ['header', 'body']) {
        const h = harness(), source = input(cue(2));
        if (phase === 'header') source.file.slice = () => ({
            arrayBuffer: async () => { throw Error('unreadable fixture header'); },
        });
        else source.file.arrayBuffer = async () => { throw Error('unreadable fixture body'); };
        await h.reader.read(source.file, h.listener);
        assert.deepEqual(h.errors, ['read-failed']);
        assert.equal(h.received.length, 0);
        await h.reader.read(new File([cue(2)], 'retry.srt', { type: 'text/plain' }), h.listener);
        assert.equal(h.received.length, 1);
        assert.deepEqual(h.unrelated, []);
    }
});
