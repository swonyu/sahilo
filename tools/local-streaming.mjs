// Starts only a separately owned, loopback-only instance of the installed signed server.
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const run = promisify(execFile);
const BUNDLE = '/Applications/Stremio.app';

const CACHE_SIZE = 512 * 1024 * 1024;
const preload = fileURLToPath(new URL('./local-streaming-loopback.cjs', import.meta.url));

function aborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Local streaming startup was cancelled.'), { name: 'AbortError' });
}

async function privateDirectory(path, create = false) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const entry = await lstat(path);
  if (!entry.isDirectory() || entry.isSymbolicLink() || (entry.mode & 0o777) !== 0o700
    || (typeof process.getuid === 'function' && entry.uid !== process.getuid())) {
    throw new Error('Local streaming requires private, owned real directories.');
  }
}

async function readSettings(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const entry = await file.stat();
    if (!entry.isFile() || entry.nlink !== 1 || (entry.mode & 0o777) !== 0o600 || entry.size > 65536
      || (typeof process.getuid === 'function' && entry.uid !== process.getuid())) {
      throw new Error('Local streaming settings must be a private regular file.');
    }
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}

async function prepareData(data) {
  if (typeof data !== 'string' || !isAbsolute(data)) throw new Error('Local streaming requires an absolute .local instance.');
  data = resolve(data);
  if (basename(dirname(data)) !== '.local' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(basename(data))) {
    throw new Error('Local streaming requires an isolated .local instance.');
  }
  await privateDirectory(dirname(data));
  await privateDirectory(data);
  const directory = join(data, 'streaming-service');
  const app = join(directory, 'app');
  const cache = join(directory, 'cache');
  const temporary = join(directory, 'tmp');
  for (const path of [directory, app, cache, temporary]) await privateDirectory(path, true);
  const settingsPath = join(app, 'server-settings.json');
  const defaults = { cacheRoot: cache, cacheRootVersion: 1, cacheRootsToClean: [], cacheSize: CACHE_SIZE,
    localAddonEnabled: false, proxyStreamsEnabled: false, remoteHttps: '' };
  try {
    const file = await open(settingsPath, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(defaults, null, 2) + '\n'); } finally { await file.close(); }
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const settings = await readSettings(settingsPath);
  if (settings.cacheRoot !== cache || !Number.isSafeInteger(settings.cacheSize) || settings.cacheSize < 0
    || settings.cacheSize > CACHE_SIZE || settings.localAddonEnabled !== false || settings.proxyStreamsEnabled !== false
    || settings.remoteHttps !== '' || !Array.isArray(settings.cacheRootsToClean) || settings.cacheRootsToClean.length
    || (settings.appPath !== undefined && settings.appPath !== app)) {
    throw new Error('Local streaming settings no longer match the isolated cache and privacy limits.');
  }
  return { directory, app, cache, temporary };
}

async function inspectInstalledBundle() {
  const directory = join(BUNDLE, 'Contents/MacOS');
  const paths = { node: join(directory, 'node'), server: join(directory, 'server.js'),
    ffmpeg: join(directory, 'ffmpeg'), ffprobe: join(directory, 'ffprobe') };
  try {
    for (const [name, path] of Object.entries(paths)) {
      const entry = await lstat(path);
      if (!entry.isFile() || entry.isSymbolicLink() || (name !== 'server' && !(entry.mode & 0o111))) throw new Error();
    }
  } catch { throw new Error('The official Stremio app and bundled streaming tools are required in /Applications.'); }
  try {
    await run('/usr/bin/codesign', ['--verify', '--strict', '--verbose=0', BUNDLE], { timeout: 5000, maxBuffer: 65536 });
    const identity = await run('/usr/bin/codesign', ['-dv', '--verbose=2', BUNDLE], { timeout: 2000, maxBuffer: 16384 });
    if (!/^TeamIdentifier=BH62GT22G7$/m.test(identity.stderr)
      || !/^Identifier=com\.westbridge\.stremio5-mac$/m.test(identity.stderr)) throw new Error();
  } catch { throw new Error('The installed Stremio app could not be verified as the expected signed application.'); }
  return paths;
}

async function ensurePortFree(port) {
  try {
    await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn'], { timeout: 2000, maxBuffer: 16384 });
  } catch (error) {
    if (error.code === 1 && !String(error.stdout || '').trim()) return;
    throw new Error(`Could not safely check local streaming port ${port}.`);
  }
  throw new Error(`Port ${port} is already in use. No existing service was stopped or adopted.`);
}

async function probeHeartbeat(origin, signal) {
  const timeout = AbortSignal.timeout(800);
  const response = await fetch(origin + '/heartbeat', { redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) { await response.body?.cancel(); return false; }
  const text = await response.text();
  return text.length <= 512 && JSON.parse(text)?.success === true;
}

function childEnvironment(paths) {
  const environment = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  for (const key of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ']) {
    if (process.env[key] !== undefined) environment[key] = process.env[key];
  }
  return { ...environment, APP_PATH: paths.app, SETTINGS_PATH: paths.app, TMPDIR: paths.temporary,
    NO_HTTPS_SERVER: '1', CASTING_DISABLED: '1', NO_NETWORK_INTERFACES: '1', DOWNLOADER_DISABLED: '1',
    STREAMIO_LOCAL_STREAMING_CHILD: '1' };
}

function ownedLifecycle(child, signal, stopTimeoutMs) {
  let ended = false, exitObserved = false, diagnostic = '', closePromise, resolveExited;
  const exited = new Promise(done => { resolveExited = done; });
  const groupAlive = () => {
    if (!Number.isInteger(child.pid) || child.pid <= 1) return false;
    try { process.kill(-child.pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw new Error('Could not check the owned streaming process.', { cause: error }); }
  };
  const send = name => {
    if (!Number.isInteger(child.pid) || child.pid <= 1) return;
    try { process.kill(-child.pid, name); }
    catch (error) { if (error.code !== 'ESRCH') throw new Error('Could not stop the owned streaming process.'); }
  };
  const confirmAbsentAfterExit = async (error, deadline) => {
    // A teardown-time EPERM is unknown, never proof that the group is absent.
    if (error.cause?.code !== 'EPERM' || Date.now() >= deadline) throw error;
    if (!exitObserved) {
      const timeout = new AbortController();
      try {
        await Promise.race([exited, delay(deadline - Date.now(), undefined, { signal: timeout.signal })]);
      } finally { timeout.abort(); }
    }
    if (!exitObserved || !(Number.isInteger(child.exitCode) || (typeof child.signalCode === 'string' && child.signalCode))
      || Date.now() >= deadline) throw error;
    while (Date.now() < deadline) {
      try { process.kill(-child.pid, 0); }
      catch (probeError) {
        if (probeError.code === 'ESRCH' && Date.now() < deadline) return true;
        if (probeError.code !== 'EPERM') throw error;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw error;
        await delay(Math.min(40, remaining));
        continue;
      }
      // A surviving group must not authorize escalation after the denied probe.
      throw error;
    }
    throw error;
  };
  const waitGroup = async () => {
    const deadline = Date.now() + stopTimeoutMs;
    try {
      while (groupAlive() && Date.now() < deadline) await delay(40);
      return !groupAlive();
    } catch (error) {
      return confirmAbsentAfterExit(error, deadline);
    }
  };
  const onAbort = () => { void close().catch(() => {}); };
  function close() {
    if (!closePromise) closePromise = (async () => {
      signal?.removeEventListener('abort', onAbort);
      if (!groupAlive()) return;
      send('SIGTERM');
      if (await waitGroup()) return;
      send('SIGKILL');
      if (!(await waitGroup())) throw new Error('The owned streaming process did not stop within its shutdown deadline.');
    })();
    return closePromise;
  }
  child.once('error', () => {
    ended = true; diagnostic = 'SPAWN_FAILED'; resolveExited({ code: null, signal: null, error: 'spawn-failed' });
    void close().catch(() => {});
  });
  child.once('exit', (code, exitSignal) => {
    ended = true; exitObserved = true; resolveExited({ code, signal: exitSignal });
    void close().catch(() => {});
  });
  child.stderr?.on('data', part => {
    // Drain output without retaining URLs, media names, native state paths or credentials.
    const text = part.toString();
    for (const code of ['STREAMIO_LOCAL_BIND_REJECTED', 'EADDRINUSE', 'ENOENT', 'EACCES']) {
      if (text.includes(code)) diagnostic = code;
    }
  });
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  return { close, exited, get ended() { return ended; }, get diagnostic() { return diagnostic; } };
}

// Dependency injection is confined to this test factory; production takes only data/signal.
export function createLocalStreamingStarter({
  inspectBundle = inspectInstalledBundle, checkPort = ensurePortFree, probe = probeHeartbeat,
  spawnChild = spawn, readyTimeoutMs = 10000, stopTimeoutMs = 1500, pollIntervalMs = 100,
} = {}) {
  return async function start({ data, signal, port = 11470 } = {}) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local streaming port.');
    const origin = `http://127.0.0.1:${port}`;
    aborted(signal);
    const bundle = await inspectBundle();
    aborted(signal);
    await checkPort(port);
    aborted(signal);
    const paths = await prepareData(data);
    aborted(signal);
    const child = spawnChild(bundle.node, ['--require', preload, bundle.server, '--ffmpeg', bundle.ffmpeg, '--ffprobe', bundle.ffprobe], {
      cwd: paths.directory, env: { ...childEnvironment(paths), STREAMIO_OWNED_ENGINE_PORT: String(port) }, detached: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    const lifecycle = ownedLifecycle(child, signal, stopTimeoutMs);
    let bound = false;
    child.on('message', message => {
      if (message?.kind === 'streamio-local-streaming-ready' && message.address === '127.0.0.1' && message.port === port) bound = true;
    });
    const deadline = Date.now() + readyTimeoutMs;
    try {
      while (Date.now() < deadline) {
        aborted(signal);
        if (lifecycle.ended) throw new Error('The owned Stremio streaming process exited before becoming ready'
          + (lifecycle.diagnostic ? ' (' + lifecycle.diagnostic + ')' : '') + '.');
        if (bound) {
          let healthy = false;
          try { healthy = await probe(origin, signal); } catch { /* Wait only inside this bounded startup attempt. */ }
          aborted(signal);
          if (healthy && !lifecycle.ended) return { close: lifecycle.close, exited: lifecycle.exited, pid: child.pid, origin };
        }
        await delay(pollIntervalMs);
      }
      throw new Error('The owned Stremio streaming process did not become ready within its startup deadline'
        + (lifecycle.diagnostic ? ' (' + lifecycle.diagnostic + ')' : '') + '.');
    } catch (error) {
      await lifecycle.close();
      throw error;
    }
  };
}

export const startLocalStreaming = createLocalStreamingStarter();
