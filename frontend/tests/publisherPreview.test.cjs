const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    MAX_SAVED_PREVIEWS, normalizeIsbn, isValidIsbn, validPage, storageKey, savedPreviewPage, savePreviewPage,
    clearPreviewPage,
} = require('../src/routes/Books/publisherPreviewState');

const accountA = 'a'.repeat(64);
const accountB = 'b'.repeat(64);
const memoryStorage = () => {
    const values = new Map();
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        values,
    };
};

test('normalizes and verifies ISBN-10 and ISBN-13 checksums', () => {
    assert.equal(normalizeIsbn('978-0-306-40615-7'), '9780306406157');
    assert.equal(isValidIsbn('0-306-40615-2'), true);
    assert.equal(isValidIsbn('0-9752298-0-X'), true);
    assert.equal(isValidIsbn('9780306406157'), true);
    assert.equal(isValidIsbn('9780306406158'), false);
    assert.equal(isValidIsbn('0306406153'), false);
    assert.equal(isValidIsbn('978030640615'), false);
    assert.equal(isValidIsbn(''), false);
});

test('accepts only integer preview pages from 1 through 9999', () => {
    assert.equal(validPage(1), true);
    assert.equal(validPage(9999), true);
    for (const value of [0, 10000, -1, 1.5, '2', NaN]) assert.equal(validPage(value), false);
});

test('stores last-read page by exact ISBN and authenticated account', () => {
    const storage = memoryStorage();
    const isbn = '9780306406157';
    assert.equal(storageKey(accountA), `streamio-publisher-preview:v1:${accountA}`);
    assert.equal(storageKey('bearer-token'), null);
    assert.equal(savePreviewPage(storage, accountA, isbn, 37), true);
    assert.equal(savedPreviewPage(storage, accountA, isbn), 37);
    assert.equal(savedPreviewPage(storage, accountA, '097522980X'), 1);
    assert.equal(savedPreviewPage(storage, accountB, isbn), 1);
    assert.equal(savePreviewPage(storage, accountA, isbn, 10000), false);
    assert.equal(clearPreviewPage(storage, accountA, isbn), true);
    assert.equal(savedPreviewPage(storage, accountA, isbn), 1);
});

test('bounds saved page entries to 50 and ignores malformed storage', () => {
    const storage = memoryStorage();
    const isbn13 = (value) => {
        const body = `978${String(value).padStart(9, '0')}`;
        const sum = body.split('').reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
        return `${body}${(10 - (sum % 10)) % 10}`;
    };
    for (let number = 1; number <= 55; number += 1) assert.equal(savePreviewPage(storage, accountA, isbn13(number), number), true);
    const raw = JSON.parse(storage.getItem(storageKey(accountA)));
    assert.equal(raw.length, MAX_SAVED_PREVIEWS);
    assert.equal(savedPreviewPage(storage, accountA, isbn13(55)), 55);
    assert.equal(savedPreviewPage(storage, accountA, isbn13(1)), 1);
    storage.setItem(storageKey(accountB), '{bad json');
    assert.equal(savedPreviewPage(storage, accountB, isbn13(1)), 1);
});

test('storage failures fail closed without preventing the preview UI', () => {
    const throwingStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    assert.equal(savedPreviewPage(throwingStorage, accountA, '9780306406157'), 1);
    assert.equal(savePreviewPage(throwingStorage, accountA, '9780306406157', 4), false);
});

test('Books mounts previews under the authenticated identity and iframe is click-created and sandboxed', () => {
    const route = fs.readFileSync(path.join(__dirname, '../src/routes/Books/Books.js'), 'utf8');
    const component = fs.readFileSync(path.join(__dirname, '../src/routes/Books/PublisherPreview.js'), 'utf8');
    const copy = require('../src/routes/Books/publisherPreviewCopy').publisherPreviewCopy();
    assert.match(route, /<PublisherPreview identity=\{identity\}\s*\/>/);
    assert.match(component, /onSubmit=\{openPreview\}/);
    assert.match(component, /sandbox=\{'allow-scripts'\}/);
    assert.doesNotMatch(component, /allow-same-origin/);
    assert.match(component, /event\.source !== frame\.contentWindow \|\| event\.origin !== 'null'/);
    assert.match(component, /data\.isbn !== activeIsbn/);
    assert.match(component, /event\.origin !== 'null'/);
    assert.match(component, /\/publisher-preview\/\?isbn=/);
    assert.match(component, /\/publisher-preview\/preview-button\.svg/);
    assert.match(component, /https:\/\/books\.google\.com\/books\?vid=ISBN/);
    assert.match(component, /key=\{previewSession\}/);
    assert.equal(copy.forgetPage, 'Forget saved page');
    assert.equal(copy.timeout, 'The publisher preview took too long to respond.');
    assert.match(component, /setActiveIsbn\(''\)/);
    assert.match(copy.availabilityNote, /selected pages only; they are not full books/);
});
