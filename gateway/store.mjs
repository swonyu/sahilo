import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  readFile,
  writeFile,
  rename,
  mkdir,
  chmod,
  realpath,
  lstat,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const scrypt = promisify(scryptCallback);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const validUsername = (value) =>
  // Keep existing identities exact. Only the canonical red-heart emoji sequence is added;
  // bare hearts, other variation selectors, controls and path separators remain invalid.
  typeof value === 'string' && value.length >= 3 && value.length <= 40 &&
  /^[a-z0-9](?:[a-z0-9_.-]|\u2764\uFE0F)*$/u.test(value);
export const validPassword = (value) =>
  typeof value === 'string' && value.length >= 14 && value.length <= 256;

export async function passwordHash(password) {
  if (!validPassword(password)) throw new Error('Password must contain 14–256 characters.');
  const salt = randomBytes(24).toString('hex');
  const hash = (await scrypt(password, salt, 64, options)).toString('hex');
  return { algorithm: 'scrypt-v1', salt, hash };
}

const dummy = { algorithm: 'scrypt-v1', salt: '0'.repeat(48), hash: '0'.repeat(128) };
export async function passwordMatches(password, value) {
  const item = value ?? dummy;
  if (typeof password !== 'string' || password.length > 256) return false;
  if (
    item.algorithm !== 'scrypt-v1' ||
    !/^[0-9a-f]{48}$/.test(item.salt) ||
    !/^[0-9a-f]{128}$/.test(item.hash)
  )
    return false;
  const result = await scrypt(password, item.salt, 64, options);
  return timingSafeEqual(result, Buffer.from(item.hash, 'hex')) && value != null;
}

export class UserStore {
  constructor(filename, { lockTimeoutMs = 5000, validKey = validUsername } = {}) {
    this.filename = path.resolve(filename);
    this.validKey = validKey;
    this.pending = Promise.resolve();
    if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 30_000)
      throw new Error('Invalid lock timeout.');
    this.lockTimeoutMs = lockTimeoutMs;
  }
  async rejectSymlink(filename) {
    try {
      if ((await lstat(filename)).isSymbolicLink())
        throw new Error('The users file must not be a symbolic link.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  async acquireLock(filename) {
    const lock = `${filename}.lock`;
    const deadline = performance.now() + this.lockTimeoutMs;
    for (;;) {
      try {
        await mkdir(lock, { mode: 0o700 });
        return () => rmdir(lock);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      // Never steal an old lock: another container may still be writing.
      if (performance.now() >= deadline) {
        const error = new Error('User database is busy; retry later.');
        error.status = 503;
        throw error;
      }
      await delay(25);
    }
  }
  async read() {
    try {
      const doc = JSON.parse(await readFile(this.filename, 'utf8'));
      if (
        doc.version !== 1 ||
        !doc.users ||
        typeof doc.users !== 'object' ||
        Array.isArray(doc.users)
      )
        throw new Error('Invalid users file');
      return doc;
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, users: {} };
      throw error;
    }
  }
  async get(username) {
    if (!this.validKey(username)) return null;
    const doc = await this.read();
    return Object.hasOwn(doc.users, username) ? doc.users[username] : null;
  }
  async update(username, operation) {
    if (!this.validKey(username))
      throw new Error(
        'Username must be 3–40 lowercase letters, numbers, dots, hyphens, or underscores.',
      );
    const change = this.pending.then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      const filename = path.join(
        await realpath(path.dirname(this.filename)),
        path.basename(this.filename),
      );
      await this.rejectSymlink(filename);
      const release = await this.acquireLock(filename);
      let temp;
      try {
        await this.rejectSymlink(filename);
        const doc = await this.read();
        const previous = Object.hasOwn(doc.users, username) ? doc.users[username] : null;
        const value = await operation(previous, doc);
        if (value == null) delete doc.users[username];
        else doc.users[username] = value;
        temp = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
        await writeFile(temp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        await rename(temp, filename);
        await chmod(filename, 0o600);
        return value;
      } finally {
        try {
          if (temp)
            await unlink(temp).catch((error) => {
              if (error.code !== 'ENOENT') throw error;
            });
        } finally {
          await release();
        }
      }
    });
    this.pending = change.catch(() => {});
    return change;
  }
}
