// Keeps "Keep me signed in" sessions across gateway restarts.
// Only SHA-256 hashes of session tokens are written, never the tokens themselves.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

const KEY = /^[0-9a-f]{64}$/;

export function createSessionPersistence({ filename, sessions, delayMs = 200 }) {
  let timer = null;
  let writing = Promise.resolve();
  const ready = (async () => {
    try {
      const doc = JSON.parse(await readFile(filename, 'utf8'));
      const now = Date.now();
      if (doc?.version !== 1 || !doc.sessions || typeof doc.sessions !== 'object') return;
      for (const [key, value] of Object.entries(doc.sessions)) {
        if (
          KEY.test(key) &&
          typeof value?.username === 'string' &&
          typeof value.revision === 'string' &&
          Number.isFinite(value.expires) &&
          value.expires > now &&
          !sessions.has(key)
        )
          sessions.set(key, { username: value.username, revision: value.revision, expires: value.expires, persistent: true });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Saved sign-ins could not be read; continuing without them.');
    }
  })();
  async function flush() {
    const now = Date.now();
    const out = {};
    for (const [key, value] of sessions)
      if (value.persistent && value.expires > now)
        out[key] = { username: value.username, revision: value.revision, expires: value.expires };
    await mkdir(path.dirname(filename), { recursive: true });
    const temporary = `${filename}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ version: 1, sessions: out }), { mode: 0o600 });
    await rename(temporary, filename);
  }
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      writing = writing.then(flush).catch(() => console.warn('Saved sign-ins could not be written.'));
    }, delayMs);
    timer.unref?.();
  }
  async function settle() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      writing = writing.then(flush).catch(() => console.warn('Saved sign-ins could not be written.'));
    }
    await ready;
    await writing;
  }
  return { ready, schedule, settle };
}
