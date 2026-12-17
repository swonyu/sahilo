// Offline original synthetic JP2/codestream fixtures; no reader documents or provider requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const patch = require('../scripts/pdfjs-runtime-patch.json');
const workerPatch = patch.workerPatch;
assert.equal(workerPatch.target, 'pdf.worker.mjs');
assert.equal(workerPatch.replacements.length, 1);
const method = workerPatch.replacements[0].after;
assert.equal(typeof method, 'string');
class JpxError extends Error {}
// Execute the exact reviewed replacement, not a duplicate parser kept in the test.
const Parser = new Function('JpxError', `return class JpxImage { ${method} };`)(JpxError);

test('generated worker contains the exact reviewed header parser and matches its pinned output hash', () => {
    const worker = fs.readFileSync(path.resolve(__dirname, '../assets/books/pdfjs/pdf.worker.mjs'));
    assert.ok(worker.toString('utf8').includes(method));
    assert.equal(crypto.createHash('sha256').update(worker).digest('hex'), workerPatch.afterSha256);
    assert.ok(!worker.toString('utf8').includes(workerPatch.replacements[0].before));
});

class Stream {
    constructor(bytes, { lazy = false, offset = 0 } = {}) {
        this.bytes = Buffer.concat([Buffer.alloc(offset), bytes]);
        this.pos = offset;
        if (!lazy) this.end = this.bytes.length;
        this.maxRead = 0;
    }
    getByte() { return this.pos < this.bytes.length ? this.bytes[this.pos++] : -1; }
    skip(length) { this.pos += length; }
    getUint16() { return this.getByte() * 256 + this.getByte(); }
    getInt32() { return this.getByte() << 24 | this.getByte() << 16 | this.getByte() << 8 | this.getByte(); }
    getBytes(length) {
        this.maxRead = Math.max(this.maxRead, length);
        const end = Math.min(this.pos + length, this.bytes.length);
        const result = this.bytes.subarray(this.pos, end);
        this.pos = end;
        return result;
    }
}
function u16(value) { const out = Buffer.alloc(2); out.writeUInt16BE(value); return out; }
function u32(value) { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; }
function raw(options = {}) {
    const { width = 235, height = 322, x0 = 0, y0 = 0, tileWidth = width, tileHeight = height,
        tileX0 = x0, tileY0 = y0, components = 1, precision = 8, dx = 1, dy = 1 } = options;
    return Buffer.concat([Buffer.from([255, 79, 255, 81]), u16(38 + 3 * components), u16(0),
        ...[width + x0, height + y0, x0, y0, tileWidth, tileHeight, tileX0, tileY0].map(u32), u16(components),
        ...Array.from({ length: components }, () => Buffer.from([precision - 1, dx, dy]))]);
}
function box(type, payload = Buffer.alloc(0), mode = 'normal') {
    if (mode === 'eof') return Buffer.concat([u32(0), Buffer.from(type), payload]);
    if (mode === 'extended') return Buffer.concat([u32(1), Buffer.from(type), u32(0), u32(16 + payload.length), payload]);
    return Buffer.concat([u32(8 + payload.length), Buffer.from(type), payload]);
}
const signature = box('jP  ', Buffer.from([13, 10, 135, 10]));
const wrap = (body, metadata = [], mode = 'normal') => Buffer.concat([signature, ...metadata, box('jp2c', body, mode)]);
const parse = (bytes, options) => Parser.parseImageProperties(new Stream(bytes, options));
const expected = (width = 235, height = 322, componentsCount = 1) => ({ width, height, bitsPerComponent: 8, componentsCount });
const rejects = bytes => assert.throws(() => parse(bytes), JpxError);

test('raw SOC/SIZ preserves return shape, origins, component count and output depth', () => {
    assert.deepEqual(parse(raw()), expected());
    assert.deepEqual(parse(raw({ width: 100, height: 200, x0: 10, y0: 20, components: 4, precision: 16 })), expected(100, 200, 4));
});
for (const mode of ['normal', 'extended', 'eof']) {
    for (const lazy of [false, true]) {
        test(`${mode} codestream box with ${lazy ? 'lazy' : 'known'} bound`, () => {
            assert.deepEqual(parse(wrap(raw(), [box('free', Buffer.from('meta'))], mode), { lazy }), expected());
        });
    }
}
test('extended metadata box and empty metadata box retain following codestream', () => {
    assert.deepEqual(parse(wrap(raw(), [box('free'), box('jp2h', Buffer.from('metadata'), 'extended')])), expected());
});
test('palette metadata containing a complete fake SOC/SIZ is ignored', () => {
    const fake = raw({ width: 65536, height: 131072, components: 3 });
    assert.deepEqual(parse(wrap(raw(), [box('jp2h', Buffer.concat([Buffer.from('palette'), fake]))])), expected());
});
test('nonzero source offset uses relative box positions and real stream end', () => {
    assert.deepEqual(parse(wrap(raw(), [box('free', Buffer.alloc(13))]), { offset: 123 }), expected());
});
test('each required raw-header truncation fails, for known and lazy streams', () => {
    const data = raw({ components: 4 });
    for (let length = 0; length < data.length; length++) {
        for (const lazy of [false, true]) assert.throws(() => parse(data.subarray(0, length), { lazy }), JpxError);
    }
});
test('required container prefix and SIZ truncation fail without bulk reads', () => {
    const data = wrap(raw(), [box('jp2h', Buffer.alloc(20))]);
    for (let length = 0; length < data.length; length++) {
        for (const lazy of [false, true]) assert.throws(() => parse(data.subarray(0, length), { lazy }), JpxError);
    }
});
test('does not eagerly consume bytes following SIZ', () => {
    const header = raw(); const data = wrap(Buffer.concat([header, Buffer.alloc(200000)]));
    const stream = new Stream(data, { lazy: true });
    assert.deepEqual(Parser.parseImageProperties(stream), expected());
    assert.equal(stream.pos, signature.length + 8 + header.length);
});
test('normal box must fit concrete end', () => {
    rejects(Buffer.concat([signature, u32(0xffffffff), Buffer.from('jp2c'), raw()]));
});
test('invalid extended lengths and unsafe integers fail', () => {
    for (const [high, low] of [[0, 15], [0, 0], [0x200000, 0], [0xffffffff, 0xffffffff]]) {
        rejects(Buffer.concat([signature, u32(1), Buffer.from('jp2c'), u32(high), u32(low), raw()]));
    }
});
test('normal metadata box smaller than header fails', () => {
    for (let length = 2; length < 8; length++) rejects(Buffer.concat([signature, u32(length), Buffer.from('free'), raw()]));
});
test('EOF metadata cannot hide another codestream box', () => {
    for (const lazy of [false, true]) assert.throws(() => parse(Buffer.concat([signature, box('free', box('jp2c', raw()), 'eof')]), { lazy }), JpxError);
});
test('lazy metadata traversal has explicit 1 MiB prefix ceiling and 4 KiB reads', () => {
    const stream = new Stream(Buffer.concat([signature, u32(1024 * 1024), Buffer.from('free'), raw()]), { lazy: true });
    assert.throws(() => Parser.parseImageProperties(stream), /oversized metadata prefix/);
    assert.equal(stream.maxRead, 0);
    const bounded = new Stream(wrap(raw(), [box('free', Buffer.alloc(9000))]), { lazy: true });
    assert.deepEqual(Parser.parseImageProperties(bounded), expected());
    assert.equal(bounded.maxRead, 4096);
});
test('known-end metadata remains bounded by its actual stream, without new 1 MiB cap', () => {
    assert.deepEqual(parse(wrap(raw(), [box('free', Buffer.alloc(1024 * 1024))])), expected());
});
test('SIZ cannot escape enclosing codestream box', () => {
    rejects(Buffer.concat([signature, u32(8 + 10), Buffer.from('jp2c'), raw()]));
});
test('raw and boxed streams require SOC immediately followed by SIZ', () => {
    for (const body of [Buffer.concat([Buffer.from([255, 81]), raw().subarray(4)]), Buffer.concat([Buffer.from([255, 79, 255, 82]), raw().subarray(4)])]) {
        rejects(body); rejects(wrap(body));
    }
});
test('SIZ length must match exact component descriptors', () => {
    for (const length of [0, 38, 40, 42, 65535]) { const data = raw(); data.writeUInt16BE(length, 4); rejects(data); }
    const zero = raw(); zero.writeUInt16BE(0, 40); rejects(zero);
    const tooMany = raw(); tooMany.writeUInt16BE(16385, 40); rejects(tooMany);
});
test('zero/negative dimensions, zero tiles and invalid tile origins fail', () => {
    for (const options of [{ width: 0 }, { height: 0 }, { tileWidth: 0 }, { tileHeight: 0 }, { tileX0: 1 }, { tileY0: 1 },
        { x0: 100, tileX0: 0, tileWidth: 100 }, { y0: 100, tileY0: 0, tileHeight: 100 }]) rejects(raw(options));
    const negative = raw(); negative.writeUInt32BE(500, 16); rejects(negative);
});
test('component sampling must be nonzero', () => { rejects(raw({ dx: 0 })); rejects(raw({ dy: 0 })); });
test('full allowed component-count SIZ parses without changing output depth', () => {
    assert.deepEqual(parse(raw({ width: 1, height: 1, components: 16384, precision: 12 })), expected(1, 1, 16384));
});
test('malformed signature, missing codestream and invalid stream bounds fail', () => {
    const badSignature = wrap(raw()); badSignature[11] = 0; rejects(badSignature);
    rejects(signature);
    const stream = new Stream(raw()); stream.end = -1; assert.throws(() => Parser.parseImageProperties(stream), /bounds/);
});
