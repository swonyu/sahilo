import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryNoticeStatus } from './account-profile.mjs';
const auth = { username: 'synthetic-viewer', key: 'synthetic-session' };
const account = { profileMarker: 'synthetic-identity', revision: 'synthetic-revision' };
test('only valid identity-bound verified email counts; pending/contact/stale do not', () => {
  for (const value of [account, { ...account, email: 'viewer@example.test' }, { ...account, recoveryData: { verify: { email: 'viewer@example.test', identity: account.profileMarker } } }, { ...account, recoveryData: { verified: { email: 'viewer@example.test', identity: 'stale' } } }]) {
    assert.equal(recoveryNoticeStatus(value, auth, { enabled: true }).verified, false);
  }
  const verified = { ...account, recoveryData: { verified: { email: 'viewer@example.test', identity: account.profileMarker } } };
  assert.equal(recoveryNoticeStatus(verified, auth, { enabled: true }).verified, true);
});
test('mail readiness never claims connectivity and exposes no private mail metadata', () => {
  assert.equal(recoveryNoticeStatus(account, auth, { enabled: false }).service, 'disabled');
  assert.equal(recoveryNoticeStatus(account, auth, { enabled: true, deliveryState: 'delivery-failed' }).service, 'unavailable');
  assert.equal(recoveryNoticeStatus(account, auth, { enabled: true, deliveryState: 'accepted' }).service, 'configured');
  assert.equal(recoveryNoticeStatus(account, auth, null).service, 'unknown');
  const result = recoveryNoticeStatus(account, auth, { enabled: true, sender: 'private@example.test', setupMessage: 'private setup' });
  assert.deepEqual(Object.keys(result).sort(), ['noticeKey', 'pendingVerification', 'service', 'verified']);
  assert.match(result.noticeKey, /^[a-f0-9]{64}$/);
});
test('dismissal scope separates account, identity and signed-in session', () => {
  const original = recoveryNoticeStatus(account, auth, null).noticeKey;
  assert.notEqual(recoveryNoticeStatus(account, { ...auth, key: 'different-session' }, null).noticeKey, original);
  assert.notEqual(recoveryNoticeStatus(account, { ...auth, username: 'different-viewer' }, null).noticeKey, original);
  assert.notEqual(recoveryNoticeStatus({ ...account, profileMarker: 'different-identity' }, auth, null).noticeKey, original);
});

test('only current identity-bound pending proof is described as awaiting verification', () => {
  const pending = { email: 'synthetic@example.test', identity: account.profileMarker, revision: account.revision, expires: Date.now() + 60000 };
  const status = verify => recoveryNoticeStatus({ ...account, recoveryData: { verify } }, auth, null);
  assert.equal(status(pending).pendingVerification, true);
  assert.equal(status({ ...pending, expires: 1 }).pendingVerification, false);
  assert.equal(status({ ...pending, identity: 'stale' }).pendingVerification, false);
  assert.equal(status({ ...pending, revision: 'stale' }).pendingVerification, false);
});
