'use strict';
const assert = require('node:assert/strict');
const { DAY, select, storageKey, claim, readSnapshot, transition, clockJump } = require('../src/App/NeonWinnerAnnouncement/announcementPolicy');
const now = 1794236400000;
const id = '0123456789ABCDEFGHIJKL';
const event = {
    id: 'neonchaos:2026-11-09:winner:1', revision: 1, disclosure: 'Fixture disclosure only', roundId: '2026-11-09', announcedAt: now,
    expiresAt: now + DAY, winnerBasis: 'listeners',
    winner: { id, name: '<script>fixture</script>', artist: 'Fixture Artist',
        url: 'https://open.spotify.com/track/' + id,
        albumCoverUrl: 'https://i.scdn.co/image/fixture' }
};
const snapshot = { schemaVersion: 1, serverNow: now, announcement: event };
let count = 0;
function check(value, expected) { assert.equal(Boolean(value), expected); count++; }
check(select(snapshot), true);
check(select(snapshot, DAY - 1), true);
check(select(snapshot, DAY), false);
check(select(snapshot, DAY + 1), false);
check(select(snapshot, -1), false);
check(select(snapshot, Infinity), false);
check(select(null), false);
check(select({ ...snapshot, announcement: null }), false);
check(select({ ...snapshot, schemaVersion: 2 }), false);
check(select({ ...snapshot, serverNow: '1794236400000' }), false);
for (const update of [
    { announcedAt: now + 1 }, { announcedAt: undefined }, { expiresAt: now + DAY + 1 },
    { winnerBasis: 'real_judges' }, { id: '' }, { revision: 2 }, { disclosure: '' }, { roundId: null },
    { announcedAt: NaN }, { expiresAt: Infinity }
]) check(select({ ...snapshot, announcement: { ...event, ...update } }), false);
for (const href of [
    'javascript:alert(1)', 'https://open.spotify.com.evil.example/track/' + id,
    'https://evil.example/track/' + id, 'http://open.spotify.com/track/' + id,
    'https://user:pass@open.spotify.com/track/' + id,
    'https://open.spotify.com:8443/track/' + id, 'https://open.spotify.com/track/wrong',
    'https://open.spotify.com/redirect?url=https://evil.example'
]) check(select({ ...snapshot, announcement: { ...event, winner: { ...event.winner, url: href } } }), false);
const unsafeArt = select({ ...snapshot, announcement: {
    ...event, winner: { ...event.winner, albumCoverUrl: 'https://evil.example/track.gif' }
} });
assert.equal(unsafeArt.artwork, null); count++;
assert.equal(select(snapshot).name, '<script>fixture</script>'); count++;
check(select({ ...snapshot, announcement: { ...event, winnerBasis: 'simulated_panel' } }), true);
assert.notEqual(storageKey('event/one'), storageKey('event?one')); count++;
const memory = new Map();
const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
check(claim(storage, event.id), true);
check(claim(storage, event.id), false);
check(claim(storage, event.id), false);
check(claim(storage, 'next-event'), true);
check(claim(null, event.id), false);
check(claim({ getItem() { throw Error('blocked'); } }, event.id), false);
check(claim({ getItem() { return null; }, setItem() { throw Error('quota'); } }, event.id), false);
check(claim({ getItem() { return null; }, setItem() {} }, event.id), false);
const timing = { requestStartedAt: 100, receivedAt: 200, now: 300, freshAfter: -1 };
check(readSnapshot(snapshot, timing), true);
assert.equal(readSnapshot(snapshot, timing).remainingMs, DAY - 200); count++;
for (const override of [{requestStartedAt: undefined}, {receivedAt: 99}, {now: 199}, {receivedAt: 10200, now: 10200}, {freshAfter: 200}, {freshAfter: 201}]) check(readSnapshot(snapshot, {...timing,...override}), false);
check(readSnapshot(snapshot, {...timing, freshAfter: 99}), true);
assert.equal(transition(event.id, select(snapshot)), 'keep'); count++;
assert.equal(transition(event.id, select({...snapshot,serverNow: now+1000})), 'keep'); count++;
assert.equal(transition(event.id, null), 'close'); count++;
assert.equal(transition(event.id, {eventId:'different-event'}), 'close'); count++;
assert.equal(transition(null, select(snapshot)), 'open'); count++;
check(clockJump(500,500),false);
check(clockJump(500,100000),true);
check(clockJump(500,-100000),true);
check(clockJump(-1,500),true);
console.log(count + ' policy assertions passed. Fixtures are not real winners.');
