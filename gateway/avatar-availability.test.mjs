import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readAvatarAvailability, avatarAvailable } from './avatar-availability.mjs';

test('operator withdrawals are reread, bounded and fail closed without changing catalog identity', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'avatar-policy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const users = join(dir, 'users.json'), file = join(dir, 'avatar-withdrawals.json');
  assert.equal(avatarAvailable('pokemon-1', readAvatarAvailability(users)), true);
  const save = value => writeFile(file, JSON.stringify(value), { mode: 0o600 });
  await save({ version: 1, withdrawn: ['pokemon-1'] });
  assert.equal(avatarAvailable('pokemon-1', readAvatarAvailability(users)), false);
  assert.equal(avatarAvailable('pokemon-2', readAvatarAvailability(users)), true);
  await save({ version: 1, withdrawn: [] });
  assert.equal(avatarAvailable('pokemon-1', readAvatarAvailability(users)), true);
  for (const value of [{ version: 2, withdrawn: [] }, { version: 1, withdrawn: ['unknown'] }, { version: 1, withdrawn: ['classic-0'] },
    { version: 1, withdrawn: ['pokemon-1', 'pokemon-1'] }, { version: 1, withdrawn: [], extra: true }]) {
    await save(value); assert.equal(readAvatarAvailability(users), null);
  }
  await writeFile(file, '{', { mode: 0o600 }); assert.equal(readAvatarAvailability(users), null);
  await writeFile(file, ' '.repeat(256 * 1024 + 1)); assert.equal(readAvatarAvailability(users), null);
  await save({ version: 1, withdrawn: [] }); await chmod(file, 0o644);
  assert.equal(readAvatarAvailability(users), null);
  await chmod(file, 0o600); await link(file, join(dir, 'hardlink'));
  assert.equal(readAvatarAvailability(users), null);
  await rm(file); await symlink(join(dir, 'hardlink'), file);
  assert.equal(readAvatarAvailability(users), null);
  await rm(file); await symlink(join(dir, 'missing'), file);
  assert.equal(readAvatarAvailability(users), null);
  assert.equal(avatarAvailable('pokemon-1', null), false);
  assert.equal(avatarAvailable('../../users.json', new Set()), false);
  assert.equal(readAvatarAvailability(undefined), null);
});
