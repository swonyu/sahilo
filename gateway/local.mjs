import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import cinemaDescriptors from '../frontend/src/common/cinema.json' with { type: 'json' };
import { UserStore, passwordHash } from './store.mjs';
import { localHeaders, remoteSourcesEnabled } from './provider-policy.mjs';

const host = '127.0.0.1';
const data = fileURLToPath(new URL('./.local', import.meta.url));
const build = fileURLToPath(new URL('../frontend/build', import.meta.url));
const users = join(data, 'users.json');
const addons = join(data, 'site-addons.json');

// The bundled core issues its own requests from a worker. Restrict that worker
// to the preset and Cinemeta's catalog host. The page can still load HTTPS
// playback URLs, including HLS segments from provider-selected media hosts.
const workerOrigins = new Set(cinemaDescriptors.map(({ transportUrl }) => new URL(transportUrl).origin));
workerOrigins.add('https://cinemeta-catalogs.strem.io');
export function cinemaPolicy(path) {
  const script = path.endsWith('.js') && !path.includes('/workers/hls.');
  return "connect-src 'self' blob: data: " + (script ? [...workerOrigins].join(' ') : 'https:');
}

export function localPort(value, fallback) {
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]{3,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535)
    throw Error('Use a numeric port from 1024 through 65535.');
  return Number(value);
}

async function directory(path) {
  await mkdir(path, { mode: 0o700, recursive: true });
  const stat = await lstat(path);
  if (!stat.isDirectory() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid()))
    throw Error('The gateway needs a private .local directory owned by the current user.');
}

async function createViewer(port) {
  await directory(data);
  await directory(join(data, 'credentials'));
  await writeFile(addons, '[]\n', { mode: 0o600, flag: 'wx' }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  const store = new UserStore(users);
  await store.rejectSymlink(users);
  if (await store.get('viewer')) {
    console.log('The local viewer already exists. Its password was left unchanged.');
    return;
  }
  await store.update('viewer', async previous => {
    if (previous) throw Error('A local viewer already exists.');
    const password = randomBytes(24).toString('base64url');
    const encoded = await passwordHash(password);
    const record = { username: 'viewer', password, website: 'http://' + host + ':' + port };
    await writeFile(join(data, 'credentials', 'viewer.json'), JSON.stringify(record, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
    return { ...encoded, profileMarker: randomBytes(32).toString('base64url'),
      revision: randomBytes(16).toString('hex'), updatedAt: new Date().toISOString() };
  });
  console.log('Local login saved in gateway/.local/credentials/viewer.json. Keep this file private.');
}

async function checkBuild() {
  try {
    const root = await lstat(build);
    if (!root.isDirectory() || !(await lstat(join(build, 'index.html'))).isFile()) throw Error();
    for (const entry of await readdir(build, { withFileTypes: true, recursive: true })) {
      if (!entry.isDirectory() && !entry.isFile()) throw Error();
    }
  } catch {
    throw Error('Build the frontend first. Expected frontend/build/index.html and regular files only.');
  }
}

async function start(port, webPort, cinema) {
  // Cinema enables the browser catalog only. Gateway provider transports
  // still require their own explicit SAHILO_ALLOW_REMOTE opt-in.
  const remoteEnabled = cinema || remoteSourcesEnabled();
  if (port === webPort) throw Error('Choose different ports for the gateway and frontend.');
  await directory(data);
  const store = new UserStore(users);
  await store.rejectSymlink(users);
  if (!(await store.get('viewer'))) throw Error('Run npm run init in gateway first.');
  await checkBuild();

  const origin = 'http://' + host + ':' + port;
  const webTarget = 'http://' + host + ':' + webPort;
  const web = express();
  web.disable('x-powered-by');
  if (!remoteEnabled) web.use(localHeaders);
  web.use((req, res, next) => {
    if (req.headers.host !== host + ':' + webPort) return res.status(421).end();
    res.set('X-Content-Type-Options', 'nosniff');
    if (cinema) {
      res.set('Content-Security-Policy', cinemaPolicy(req.path));
      res.set('Referrer-Policy', 'no-referrer');
    }
    next();
  });
  web.use(express.static(build, { dotfiles: 'deny', redirect: false, index: 'index.html' }));
  web.get(/.*/, (req, res) => {
    if (req.accepts('html') && !req.path.split('/').at(-1).includes('.')) {
      return res.sendFile(join(build, 'index.html'));
    }
    res.status(404).end();
  });
  const staticServer = http.createServer(web);
  staticServer.listen(webPort, host);
  await once(staticServer, 'listening');
  let gateway;
  try {
    const { createGateway } = await import('./server.mjs');
    gateway = createGateway({
      publicOrigin: origin, webTarget, usersFile: users, addonsFile: addons,
      privateOrigin: '', trustedConnectorIP: '', privateMangaConfigFile: '', suwayomiMangaConfigFile: '',
      directWeb: true, secureCookie: false, sharedAddons: false, allowStreaming: false,
      atlasUsers: process.env.SAHILO_LOCAL_OWNER === '1' ? ['viewer'] : [],
      recoveryMailer: { enabled: false, setupMessage: 'Mail is off in the local edition.' },
      celebrationAccountIds: [], localOnly: !remoteEnabled, localStandalone: true,
      catalogPreset: cinema ? 'cinema' : undefined,
    });
    gateway.server.listen(port, host);
    await once(gateway.server, 'listening');
  } catch (error) {
    staticServer.close();
    gateway?.server.close();
    throw error;
  }
  const mode = cinema ? 'cinema catalog enabled' : remoteEnabled ? 'remote sources enabled' : 'local sources only';
  console.log('Open ' + origin + ' (' + mode + ').');
  let closing = false;
  function stop() {
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => process.exit(1), 15000);
    deadline.unref();
    gateway.server.close(async () => {
      staticServer.close();
      try { await gateway.settle(); }
      catch { process.exitCode = 1; }
      clearTimeout(deadline);
    });
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    // Separate origins keep browser profile storage separate by default.
    const cinema = process.argv[2] === 'cinema';
    const port = localPort(process.env.SAHILO_PORT, cinema ? 8082 : 8080);
    const webPort = localPort(process.env.SAHILO_WEB_PORT, cinema ? 8083 : 8081);
    if (!process.argv[2] || cinema) await start(port, webPort, cinema);
    else if (process.argv[2] === 'init') await createViewer(port);
    else throw Error('Use npm run init, npm start or npm run cinema.');
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? 'A local port is in use. Set SAHILO_PORT and SAHILO_WEB_PORT.' : error.message);
    process.exitCode = 1;
  }
}
