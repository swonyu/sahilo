const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const branding = 'branding/sahlio-opaque-20261117-c651a744';
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');

test('installed app identity is Sahilo with stable root launch and real opaque icon variants', () => {
    assert.equal(manifest.name, 'Sahilo');
    assert.equal(manifest.short_name, 'Sahilo');
    assert.equal(manifest.id, './');
    assert.equal(manifest.scope, './');
    assert.equal(manifest.start_url, './');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.lang, 'en');
    const maskable = manifest.icons.find(icon => icon.purpose === 'maskable' && icon.sizes === '1024x1024');
    assert.ok(maskable, 'a full-resolution maskable icon is available');
    assert.equal(maskable.src, branding + '/maskable-1024.png');
    for (const icon of manifest.icons) {
        assert.ok(icon.src.startsWith(branding + '/'), 'new installs use only the chosen identity');
        const bytes = fs.readFileSync(path.join(root, 'assets', icon.src));
        if (icon.type === 'image/png') {
            assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
            assert.equal(icon.sizes, bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20));
            assert.equal(bytes[25], 2, 'supplied PNG is RGB without transparency');
        } else {
            assert.equal(icon.type, 'image/vnd.microsoft.icon');
            assert.equal(bytes.readUInt32LE(0), 0x00010000);
        }
    }
});

test('HTML exposes the same brand for tabs and Apple installation without old branded splash screens', () => {
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<title>Sahilo<\/title>/);
    assert.match(html, /name="apple-mobile-web-app-title" content="Sahilo"/);
    assert.match(html, /rel="manifest"[^>]*href="\/manifest\.json"/);
    assert.match(html, /rel="manifest"[^>]*crossorigin="use-credentials"/);
    assert.ok(html.includes('/' + branding + '/apple-touch-icon.png'));
    assert.ok(html.includes('/' + branding + '/favicon.ico'));
    assert.doesNotMatch(html, /apple-touch-startup-image/);
    const touch = fs.readFileSync(path.join(root, 'assets', branding, 'apple-touch-icon.png'));
    assert.equal(touch.readUInt32BE(16), 180);
    assert.equal(touch.readUInt32BE(20), 180);
    assert.equal(touch[25], 2);
});

test('retiring a legacy worker clears offline caches and registration without navigating open players', async () => {
    const events = new Map();
    const deleted = [];
    const navigations = [];
    let skipWaiting = 0;
    let unregistered = 0;
    let completion;
    const context = {
        self: {
            addEventListener: (name, listener) => events.set(name, listener),
            skipWaiting: () => { skipWaiting += 1; return Promise.resolve(); },
            registration: { unregister: async () => { unregistered += 1; return true; } },
            clients: { matchAll: async () => [{
                url: 'https://streamio.fixture.invalid/#/player/owned-video',
                navigate: async url => navigations.push(url),
            }] },
        },
        caches: { keys: async () => ['legacy-streamio-cache'], delete: async name => { deleted.push(name); return true; } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'deploy-service-worker.js'), 'utf8'), context);
    await events.get('install')();
    events.get('activate')({ waitUntil: work => { completion = work; } });
    await completion;
    assert.equal(skipWaiting, 1);
    assert.deepEqual(deleted, ['legacy-streamio-cache']);
    assert.equal(unregistered, 1);
    assert.deepEqual(navigations, [], 'an active playback document must stay in place');
});
