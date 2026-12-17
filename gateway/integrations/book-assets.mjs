// Only the checked manifest supplies paths, expected byte counts and digests.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';

export function verifiedAsset(url, size, digest) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 64 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(digest)) throw Error('invalid_asset_metadata');
  const fd = openSync(url, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size !== size) throw Error('invalid_asset_length');
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const count = readSync(fd, bytes, offset, size - offset, offset);
      if (!count) throw Error('invalid_asset_length');
      offset += count;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('invalid_asset_hash');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function assetReady(...args) {
  try { verifiedAsset(...args); return true; }
  catch { return false; }
}
