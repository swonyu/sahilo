const test = require('node:test');
const assert = require('node:assert/strict');
const { projectRoundState: project, readRoundState: read } = require('../src/App/NeonWinnerAnnouncement/roundStatePolicy');
const NOW = 1794236400000;
function fixture() { return { schemaVersion: 1, serverNow: NOW, privateData: 'removed', round: {
    id: '2026-11-09', opensAt: NOW - 100, closesAt: NOW + 100, status: 'open', timingManaged: true,
    announcedAt: null, nextNomineesVisibleAt: null, winnerId: null, winnerBasis: null, reviews: 'removed',
    candidates: ['A','B','C'].map((x) => ({ id: x.repeat(22), name: 'Synthetic '+x, artist: 'Fixture',
        url: 'https://open.spotify.com/track/'+x.repeat(22), albumCoverUrl: null, votes: 5 }))
} }; }
function finalized(status = 'winner') { const s = fixture(); Object.assign(s.round, { status, closesAt: NOW - 50,
    announcedAt: NOW - 10, nextNomineesVisibleAt: NOW - 10 + 3600000,
    winnerId: status === 'tie' ? null : 'A'.repeat(22), winnerBasis: status === 'tie' ? null : 'listeners' }); return s; }
test('empty and open round projection strips all non-public fields', () => {
    assert.equal(project({ schemaVersion: 1, serverNow: NOW, round: null }).round, null);
    const data = project(fixture()); assert.equal(data.round.status, 'open'); assert.equal(data.round.candidates.length, 3);
    for (const word of ['privateData', 'reviews', 'votes']) assert.ok(!JSON.stringify(data).includes(word));
});
test('time passing can only close voting, never invent winner or new nominees', () => {
    const data = project(fixture(), 100); assert.equal(data.round.status, 'closed'); assert.equal(data.round.winnerId, null);
    assert.equal(data.round.announcedAt, null); assert.equal(data.round.nextNomineesVisibleAt, null);
});
test('all finalized statuses and unknown legacy basis are represented honestly', () => {
    for (const status of ['winner', 'tie', 'applied']) assert.equal(project(finalized(status)).round.status, status);
    const legacy = finalized(); Object.assign(legacy.round, { timingManaged: false, winnerBasis: null, announcedAt: null, nextNomineesVisibleAt: null });
    assert.equal(project(legacy).round.winnerBasis, null); assert.equal(project(legacy).round.announcedAt, null);
});
test('future, malformed, premature winners and contradictory status metadata are rejected', () => {
    const mutations = [
        s => s.schemaVersion = 2, s => s.serverNow = Infinity, s => s.round.opensAt = NOW + 1,
        s => s.round.closesAt = s.round.opensAt, s => s.round.status = 'private',
        s => s.round.status = 'winner', s => s.round.winnerId = 'A'.repeat(22), s => s.round.winnerBasis = 'listeners',
        s => s.round.timingManaged = 'true', s => s.round.announcedAt = NOW, s => s.round.nextNomineesVisibleAt = NOW + 3600000,
        s => s.round.candidates.pop(), s => s.round.candidates[1].id = s.round.candidates[0].id,
        s => s.round.candidates[0].url = 'https://evil.test/track/'+s.round.candidates[0].id,
        s => s.round.candidates[0].url = 'https://open.spotify.com/track/'+s.round.candidates[1].id,
        s => s.round.candidates[0].name = 'bad\nname', s => s.round.candidates[0].artist = ''
    ];
    for (const mutate of mutations) { const s = fixture(); mutate(s); assert.equal(project(s), undefined); }
    for (const mutate of [s=>s.round.announcedAt=NOW+1, s=>s.round.nextNomineesVisibleAt++, s=>s.round.announcedAt=NOW-1000,
        s=>s.round.winnerId='Z'.repeat(22), s=>s.round.winnerBasis='real_judges', s=>s.round.closesAt=NOW+1,
        s=>s.round.timingManaged=false]) { const s=finalized(); mutate(s); assert.equal(project(s), undefined); }
});
test('invalid artwork is omitted; Spotify query survives; untrusted userinfo is rejected', () => {
    const s=fixture(); s.round.candidates[0].albumCoverUrl='https://tracker.test/x'; s.round.candidates[0].url+='?si=fixture';
    const data=project(s); assert.equal(data.round.candidates[0].albumCoverUrl,null); assert.ok(data.round.candidates[0].url.endsWith('?si=fixture'));
    s.round.candidates[0].url='https://attacker@open.spotify.com/track/'+'A'.repeat(22); assert.equal(project(s),undefined);
});
test('elapsed requests, stale data, clock reversal and post-resume stale receipts fail closed', () => {
    const result={snapshot:fixture(),requestStartedAt:10,receivedAt:20}; assert.equal(read(result,20).serverNow,NOW+10);
    assert.equal(read(result,60021),undefined); assert.equal(read(result,19),undefined); assert.equal(read(result,20,10),undefined);
    assert.equal(read({...result,receivedAt:10011},10011),undefined);
    assert.equal(project(fixture(), -1),undefined); assert.equal(project(fixture(), Infinity),undefined);
});
module.exports = { fixture, finalized };
