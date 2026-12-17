const test = require('node:test');
const assert = require('node:assert/strict');
const { noticeCopy, claimNotice } = require('../src/App/recoveryNoticePolicy');
const recovery = (letter, extra = {}) => ({ noticeKey: letter.repeat(64), verified: false, service: 'configured', ...extra });
test('verified accounts are never prompted; missing status cannot imply verification failure', () => {
    assert.equal(noticeCopy(recovery('a', { verified: true })), null);
    assert.equal(noticeCopy(undefined), null);
    assert.equal(claimNotice(recovery('a', { verified: true })), false);
});
test('unverified account explains verification prerequisite without claiming delivery is working', () => {
    assert.match(noticeCopy(recovery('b')), /add and verify/);
    assert.doesNotMatch(noticeCopy(recovery('b')), /connected|delivered|working/);
    assert.match(noticeCopy(recovery('b', { service: 'disabled' })), /currently disabled/);
    assert.match(noticeCopy(recovery('b', { service: 'unavailable' })), /currently unavailable/);
    assert.match(noticeCopy(recovery('b', { service: 'unknown' })), /has not been confirmed/);
});
test('one reminder per session/account, independent across switches; storage failure does not nag', () => {
    const values = new Map();
    const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
    assert.equal(claimNotice(recovery('c'), storage), true);
    assert.equal(claimNotice(recovery('c'), storage), false);
    assert.equal(claimNotice(recovery('d'), storage), true);
    assert.equal(claimNotice(recovery('c'), storage), false);
    const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
    assert.equal(claimNotice(recovery('e'), blocked), true);
    assert.equal(claimNotice(recovery('e'), blocked), false);
    assert.equal(claimNotice(recovery('f'), storage), true);
});

test('pending verification is never described as a working reset address', () => {
    const text = noticeCopy(recovery('a', { pendingVerification: true }));
    assert.match(text, /awaiting verification/);
    assert.match(text, /reset is unavailable/);
    assert.match(text, /enter the verification code/);
});
