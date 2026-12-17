// Optional deployment-owned configuration. No HTTP input or shared administrator key.
import { constants, openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { createKomgaReader } from './manga-reader.mjs';
import { createSuwayomiReader } from './manga-suwayomi-reader.mjs';

const MAX_BYTES = 64 * 1024;
const ACCOUNT = /^[a-f0-9]{64}$/;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));

export class PrivateReaderConfigurationError extends Error {
  constructor() {
    // Paths, account IDs, URLs and credential values must never enter startup logs.
    super('Private manga reader configuration is invalid or not protected.');
    this.code = 'PRIVATE_READER_CONFIG_INVALID';
  }
}

function protectedJSON(filename) {
  let descriptor;
  try {
    if (typeof filename !== 'string' || !isAbsolute(filename) || realpathSync(filename) !== resolve(filename)) throw new Error();
    descriptor = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 ||
        (typeof process.getuid === 'function' && before.uid !== process.getuid()) ||
        before.size < 2 || before.size > MAX_BYTES) throw new Error();
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(descriptor, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(descriptor);
    if (length !== before.size || length > MAX_BYTES || after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error();
    try { return JSON.parse(buffer.subarray(0, length).toString('utf8')); }
    finally { buffer.fill(0); }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function loadConfiguredKomgaReader({ filename, readerFactory = createKomgaReader, logger = console } = {}) {
  if (filename === undefined || filename === null || filename === '') return null;
  try {
    const config = protectedJSON(filename);
    if (!exact(config, ['version', 'baseUrl', 'accounts']) || config.version !== 1 ||
        typeof config.baseUrl !== 'string' || !plain(config.accounts)) throw new Error();
    const entries = Object.entries(config.accounts);
    if (entries.length < 1 || entries.length > 100) throw new Error();
    const credentials = new Map();
    const keys = new Set();
    for (const [accountId, entry] of entries) {
      if (!ACCOUNT.test(accountId) || !exact(entry, ['apiKey']) || typeof entry.apiKey !== 'string' ||
          !/^[\x21-\x7e]{8,2048}$/.test(entry.apiKey) || keys.has(entry.apiKey)) throw new Error();
      keys.add(entry.apiKey);
      credentials.set(accountId, entry.apiKey);
    }
    const reader = readerFactory({
      baseUrl: config.baseUrl,
      authorizationFor: accountId => credentials.has(accountId)
        ? { 'X-API-Key': credentials.get(accountId) } : null,
    });
    reader.hasAccount = accountId => typeof accountId === 'string' && credentials.has(accountId);
    logger.info?.(JSON.stringify({ surface: 'manga', event: 'private_reader_configured', accounts: credentials.size }));
    return reader;
  } catch {
    throw new PrivateReaderConfigurationError();
  }
}

// Stable Suwayomi has one server-wide identity. This configuration deliberately
// accepts exactly one Streamio account and a reviewed, finite set of manga IDs.
export function loadConfiguredSuwayomiReader({ filename, readerFactory = createSuwayomiReader, logger = console } = {}) {
  if (filename === undefined || filename === null || filename === '') return null;
  try {
    const config = protectedJSON(filename);
    if (!exact(config, ['version', 'baseUrl', 'accountId', 'approvedMangaIds', 'pagePreparationApproved', 'credentials']) ||
        config.version !== 1 || typeof config.baseUrl !== 'string' ||
        typeof config.accountId !== 'string' || !ACCOUNT.test(config.accountId) ||
        config.pagePreparationApproved !== true || !Array.isArray(config.approvedMangaIds) ||
        config.approvedMangaIds.length < 1 || config.approvedMangaIds.length > 256 ||
        config.approvedMangaIds.some(id => !Number.isInteger(id) || id < 1 || id > 2147483647) ||
        new Set(config.approvedMangaIds).size !== config.approvedMangaIds.length ||
        !exact(config.credentials, ['username', 'password'])) throw new Error();
    const { username, password } = config.credentials;
    if (typeof username !== 'string' || !/^[\x21-\x39\x3b-\x7e]{1,256}$/.test(username) ||
        typeof password !== 'string' || !/^[\x20-\x7e]{1,2048}$/.test(password)) throw new Error();
    const authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
    const reader = readerFactory({
      baseUrl: config.baseUrl, accountId: config.accountId,
      approvedMangaIds: config.approvedMangaIds, pagePreparationApproved: true,
      // The protected production loader never exposes the constructor's local-fixture bypass.
      allowLocalhostHttp: false,
      authorizationFor: accountId => accountId === config.accountId ? { Authorization: authorization } : null,
      logger,
    });
    logger.info?.(JSON.stringify({ surface: 'manga', event: 'private_reader_configured', accounts: 1 }));
    return reader;
  } catch {
    throw new PrivateReaderConfigurationError();
  }
}

export function loadConfiguredPrivateReader({ komgaFilename, suwayomiFilename, logger = console } = {}) {
  const configured = value => value !== undefined && value !== null && value !== '';
  // Reject conflicting configuration before opening either file or constructing a reader.
  if (configured(komgaFilename) && configured(suwayomiFilename)) throw new PrivateReaderConfigurationError();
  return configured(suwayomiFilename)
    ? loadConfiguredSuwayomiReader({ filename: suwayomiFilename, logger })
    : loadConfiguredKomgaReader({ filename: komgaFilename, logger });
}
