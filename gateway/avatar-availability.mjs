import { constants, openSync, closeSync, lstatSync, fstatSync, readSync } from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { validCatalogAvatar, getAvatar } from './avatar-catalog.mjs';

const MAX_BYTES = 256 * 1024;
// Operator-owned file beside users.json: {"version":1,"withdrawn":["character-40000001"]}.
// Only portrait IDs are supported; the 32 existing sprites share immutable sheets.
// A null snapshot fails closed. Never cache it: withdrawal applies to the next request.
export function readAvatarAvailability(usersFile) {
  let fd;
  try {
    if (typeof usersFile !== 'string' || !isAbsolute(usersFile)) return null;
    const filename = join(dirname(usersFile), 'avatar-withdrawals.json');
    let entry;
    try { entry = lstatSync(filename); }
    catch (error) { if (error.code === 'ENOENT') return new Set(); throw error; }
    if (!entry.isFile() || entry.isSymbolicLink()) return null;
    fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.ino !== entry.ino || before.dev !== entry.dev || before.nlink !== 1 ||
        (before.mode & 0o777) !== 0o600 || (typeof process.getuid === 'function' && before.uid !== process.getuid()) ||
        before.size < 2 || before.size > MAX_BYTES) return null;
    const buffer = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs) return null;
    const value = JSON.parse(buffer.subarray(0, length).toString('utf8'));
    if (!value || Array.isArray(value) || Object.keys(value).length !== 2 || value.version !== 1 ||
        !Array.isArray(value.withdrawn) || value.withdrawn.length > 10000 ||
        !value.withdrawn.every(id => Boolean(getAvatar(id)?.image)) || new Set(value.withdrawn).size !== value.withdrawn.length) return null;
    return new Set(value.withdrawn);
  } catch { return null; }
  finally { if (fd !== undefined) { try { closeSync(fd); } catch {} } }
}

export const avatarAvailable = (id, withdrawals) => validCatalogAvatar(id) && withdrawals !== null && !withdrawals.has(id);

export function unavailableAvatar(res) {
  return res.set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff').type('image/svg+xml').send(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" role="img" aria-label="Picture unavailable"><rect width="96" height="96" rx="16" fill="#342630"/><circle cx="48" cy="34" r="16" fill="#b7a9b0"/><path d="M18 85a30 30 0 0 1 60 0" fill="#b7a9b0"/></svg>');
}
