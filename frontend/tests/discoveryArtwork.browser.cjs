// Streamio artwork recovery checks, 2026. GPL-2.0; see frontend/LICENSE.md.
// Run with Node 22+ and ROUTER_CHROME_BIN pointing to installed Chromium.
// Real React/DOM/images on loopback; synthetic metadata/account/navigation, no provider acceptance.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const frontend = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
    if (!process.env.ROUTER_CHROME_BIN) throw Error('Set ROUTER_CHROME_BIN to installed Chromium.');
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-discovery-artwork-'));
    const output = path.join(temp, 'fixture');
    const result = {
        startedAt: new Date().toISOString(),
        scope: 'Native component browser checks with synthetic metadata, posters, account and navigation.',
        checks: [], sourceSha256: {}, blockedRequests: [], posterRequests: [], exceptions: [],
    };
    let browser, socket, server, send;
    const pending = new Map();
    const check = (name, passed, detail) => result.checks.push({ name, passed: Boolean(passed), detail });
    try {
        for (const name of [
            'src/routes/Board/SurpriseMe.js', 'src/routes/Board/DiscoveryShelves.js',
            'src/routes/Board/CommunityShelf.js', 'src/routes/Board/useDiscovery.js',
            'tests/discoveryArtwork.fixture.cjs', 'tests/discoveryArtwork.browser.cjs',
        ]) result.sourceSha256[name] = createHash('sha256').update(await fs.readFile(path.join(frontend, name))).digest('hex');
        const build = spawnSync(process.execPath, [path.join(__dirname, 'discoveryArtwork.fixture.cjs')], {
            env: { ...process.env, DISCOVERY_ARTWORK_FIXTURE_OUTPUT: output }, encoding: 'utf8',
        });
        if (build.status !== 0) throw Error('Fixture build failed:\n' + build.stdout + '\n' + build.stderr);
        server = http.createServer(async (req, res) => {
            const name = req.url.split('?')[0].replace(/^\//, '') || 'index.html';
            res.setHeader('Cache-Control', 'no-store');
            if (name.startsWith('poster/')) {
                result.posterRequests.push(name);
                if (name.includes('broken')) { res.writeHead(404).end('Synthetic missing poster'); return; }
                if (!/^poster\/(?:blue|green)\.svg$/.test(name)) { res.writeHead(404).end(); return; }
                res.setHeader('Content-Type', 'image/svg+xml');
                res.end('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="240"><rect width="160" height="240" fill="' + (name.includes('blue') ? '#315a9b' : '#3b7560') + '"/><circle cx="80" cy="90" r="36" fill="#f9e3ac"/><path d="M30 190L80 125L130 190Z" fill="#e7c5a1"/></svg>');
                return;
            }
            if (!['index.html', 'fixture.js', 'fixture.css'].includes(name)) { res.writeHead(404).end(); return; }
            res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html');
            try { res.end(await fs.readFile(path.join(output, name))); } catch { res.writeHead(500).end(); }
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + server.address().port;
        result.loopbackPort = server.address().port;
        browser = spawn(process.env.ROUTER_CHROME_BIN, [
            '--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
            '--user-data-dir=' + path.join(temp, 'profile'), '--no-first-run', '--no-default-browser-check',
            '--disable-background-networking', '--disable-component-update',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        const endpoint = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('Browser startup timeout')), 10000);
            let text = '';
            browser.once('error', error => { clearTimeout(timer); reject(error); });
            browser.stderr.on('data', chunk => {
                text += chunk;
                const match = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
                if (match) { clearTimeout(timer); resolve(match[1]); }
            });
        });
        socket = new WebSocket(endpoint);
        await once(socket, 'open');
        let sequence = 0;
        send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 10000);
            pending.set(id, { resolve, reject, timer });
            socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
        socket.onmessage = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id && pending.has(message.id)) {
                const job = pending.get(message.id);
                pending.delete(message.id); clearTimeout(job.timer);
                if (message.error) {
                    job.reject(Error(JSON.stringify(message.error)));
                } else {
                    job.resolve(message.result);
                }
            }
            if (message.method === 'Runtime.exceptionThrown') result.exceptions.push(message.params.exceptionDetails.text);
            if (message.method === 'Fetch.requestPaused') {
                const { requestId, request } = message.params;
                const allowed = request.url.startsWith(origin + '/');
                if (!allowed) result.blockedRequests.push(request.url);
                void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
                    allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }, message.sessionId)
                    .catch(error => result.exceptions.push(error.message));
            }
        };
        result.browser = await send('Browser.getVersion');
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Runtime.enable', {}, sessionId);
        await send('Page.enable', {}, sessionId);
        await send('Page.bringToFront', {}, sessionId);
        await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
        const evaluate = async expression => {
            const data = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
            if (data.exceptionDetails) throw Error(data.exceptionDetails.exception?.description || data.exceptionDetails.text);
            return data.result.value;
        };
        const waitFor = async expression => {
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) { if (await evaluate(expression)) return; await delay(20); }
            throw Error('Timed out: ' + expression + '; state: ' + JSON.stringify(await evaluate('({text:document.body.innerText,active:document.activeElement.outerHTML,focused:document.hasFocus()})')));
        };
        const pressEnter = async () => {
            for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
                type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
                ...(type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}),
            }, sessionId);
        };
        const imageState = selector => evaluate('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); return el && { src: new URL(el.src).pathname, complete: el.complete, naturalWidth: el.naturalWidth, visibility: getComputedStyle(el).visibility, alt: el.alt }; })()');
        const waitImage = async (selector, successful) => {
            await waitFor('!!document.querySelector(' + JSON.stringify(selector) + ')');
            await evaluate('document.querySelector(' + JSON.stringify(selector) + ').scrollIntoView({block:"center"})');
            await waitFor('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); return el?.complete && ' + (successful ? 'el.naturalWidth > 0' : 'el.naturalWidth === 0 && getComputedStyle(el).visibility === "hidden"') + '; })()');
            return imageState(selector);
        };
        await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
        await send('Page.navigate', { url: origin + '/' }, sessionId);
        await waitFor('window.__ready === true');

        // Real keyboard selection: a missing poster must not hide the next suggestion's successful poster.
        await evaluate('window.__setPool([window.__item("tt900001","/poster/broken-first.svg","First fixture")]); document.querySelector("#surprise button").focus()');
        await pressEnter();
        const first = await waitImage('#surprise img', false);
        check('failed suggestion poster stays hidden with decorative alt text', first.visibility === 'hidden' && first.alt === '', first);
        await evaluate('window.__setPool([window.__item("tt900001","/poster/broken-first.svg","First fixture"),window.__item("tt900002","/poster/blue.svg","رحلة إلى القمر")])');
        await pressEnter();
        const next = await waitImage('#surprise img', true);
        check('next suggestion reveals its successfully loaded poster', next.visibility === 'visible', next);
        check('suggestion change retains keyboard focus and Arabic title direction',
            await evaluate('document.activeElement === document.querySelector("#surprise button") && document.querySelector("#surprise h3").textContent === "رحلة إلى القمر" && getComputedStyle(document.querySelector("#surprise h3")).direction === "rtl"'));

        // A metadata refresh may replace the poster URL without changing the selected content ID.
        await evaluate('window.__setPool([window.__item("tt900002","/poster/broken-refresh.svg","رحلة إلى القمر")])');
        await waitImage('#surprise img', false);
        await evaluate('window.__surpriseLink = document.querySelector("#surprise a"); window.__surpriseLink.focus(); window.__setPool([window.__item("tt900002","/poster/green.svg","رحلة إلى القمر")])');
        const refreshed = await waitImage('#surprise img', true);
        check('selected title recovers from a failed poster after metadata refresh', refreshed.visibility === 'visible', refreshed);
        check('selected title refresh retains its details link and focus',
            await evaluate('document.querySelector("#surprise a") === window.__surpriseLink && document.activeElement === window.__surpriseLink'));

        // useDiscovery retains content keys during metadata refresh; only the image needs a fresh lifecycle.
        await evaluate('window.__setDiscovery([window.__item("tt900003","/poster/broken-shelf.svg","حكاية جديدة")])');
        await waitImage('#discovery img', false);
        await evaluate('window.__card = document.querySelector("#discovery .DiscoveryShelves__card"); window.__card.focus(); window.__setDiscovery([window.__item("tt900003","/poster/blue.svg","حكاية جديدة")])');
        const shelf = await waitImage('#discovery img', true);
        check('discovery card reveals changed successful poster after failure', shelf.visibility === 'visible', shelf);
        check('discovery refresh retains content link, keyboard focus and Arabic direction',
            await evaluate('document.querySelector("#discovery .DiscoveryShelves__card") === window.__card && document.activeElement === window.__card && getComputedStyle(window.__card.querySelector("h3")).direction === "rtl"'));
        await pressEnter();
        check('keyboard details navigation retains the content destination',
            await evaluate('window.__navigations.at(-1) === "#/detail/movie/tt900003"'));
        await evaluate('window.__image = document.querySelector("#discovery img"); window.__setDiscovery([window.__item("tt900003","/poster/blue.svg","حكاية محدثة")])');
        check('unchanged poster URL preserves its already loaded image',
            await evaluate('document.querySelector("#discovery img") === window.__image && window.__image.naturalWidth > 0'));

        // No-poster metadata must still offer the title and details, with no broken-image placeholder.
        await evaluate('window.__setPool([window.__item("tt900002",null,"رحلة إلى القمر")]); window.__setDiscovery([window.__item("tt900003",null,"حكاية جديدة")])');
        check('absent posters preserve titles and details without empty images',
            await evaluate('!document.querySelector("#surprise img") && !document.querySelector("#discovery img") && document.querySelector("#surprise a").getAttribute("href") === "#/detail/movie/tt900002" && window.__card.getAttribute("href") === "#/detail/movie/tt900003"'));

        // Community clears old items while loading, so it is a control, not a product change.
        await evaluate('window.__mountCommunity()');
        await waitFor('window.__communityRequests.length === 1');
        await evaluate('window.__resolveCommunity([window.__item("tt900004","/poster/broken-community.svg","Community fixture")])');
        await waitFor('!!document.querySelector("#community img")');
        await waitImage('#community img', false);
        await evaluate('window.dispatchEvent(new Event("streamio:community-sharing-updated"))');
        await waitFor('window.__communityRequests.length === 2 && !document.querySelector("#community img")');
        await evaluate('window.__resolveCommunity([window.__item("tt900004","/poster/green.svg","Community fixture")])');
        await waitFor('!!document.querySelector("#community img")');
        const community = await waitImage('#community img', true);
        check('unchanged community loading lifecycle already restores a replacement poster', community.visibility === 'visible', community);

        // Targeted emulated layout checks use real component styles, not the full application shell.
        await evaluate('window.__setPool([window.__item("tt900002","/poster/green.svg","رحلة إلى القمر")]); window.__setDiscovery([window.__item("tt900003","/poster/blue.svg","حكاية جديدة")])');
        await waitImage('#surprise img', true);
        for (const [width, height] of [[390, 844], [820, 1180]]) {
            await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
            const controls = [];
            for (const selector of ['#surprise button', '#surprise a', '#discovery .DiscoveryShelves__card']) {
                await evaluate('document.querySelector(' + JSON.stringify(selector) + ').scrollIntoView({block:"center"})');
                controls.push(await evaluate('(() => { const el=document.querySelector(' + JSON.stringify(selector) + ');const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {selector:' + JSON.stringify(selector) + ',left:r.left,right:r.right,width:r.width,height:r.height,hit:hit===el||el.contains(hit),titleDirection:document.querySelector("#discovery h3").getAttribute("dir")};})()'));
            }
            const outerWidth = await evaluate('({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth})');
            check('emulated ' + width + 'px layout keeps details controls visible and actionable',
                outerWidth.scroll <= outerWidth.client && controls.every(control => control.height >= 44 && control.left >= 0 && control.right <= width && control.hit),
                { width, height, outerWidth, controls });
            if (width === 390 && process.env.DISCOVERY_ARTWORK_SCREENSHOT) {
                await evaluate('window.scrollTo(0,0)');
                const screenshot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
                await fs.writeFile(process.env.DISCOVERY_ARTWORK_SCREENSHOT, Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
            }
        }
        check('fixture makes no non-loopback requests', result.blockedRequests.length === 0, result.blockedRequests);
        check('fixture has no uncaught browser exceptions', result.exceptions.length === 0, result.exceptions);
    } catch (error) {
        result.error = error.stack || error.message;
        check('runner completed all intended checks', false, error.message);
    } finally {
        if (socket?.readyState === WebSocket.OPEN && send) await send('Browser.close').catch(() => {});
        socket?.close();
        for (const job of pending.values()) clearTimeout(job.timer);
        pending.clear();
        if (browser && browser.exitCode === null && browser.signalCode === null) {
            await Promise.race([once(browser, 'exit'), delay(2000)]);
            if (browser.exitCode === null && browser.signalCode === null) {
                browser.kill('SIGTERM');
                await Promise.race([once(browser, 'exit'), delay(2000)]);
            }
            if (browser.exitCode === null && browser.signalCode === null) {
                browser.kill('SIGKILL');
                await once(browser, 'exit');
            }
        }
        if (server?.listening) await new Promise(resolve => server.close(resolve));
        await fs.rm(temp, { recursive: true, force: true });
        result.cleanup = { ownedBrowserStopped: !browser || browser.exitCode !== null || browser.signalCode !== null, loopbackServerClosed: !server?.listening, temporaryProfileRemoved: true };
    }
    result.finishedAt = new Date().toISOString();
    result.passed = result.checks.filter(check => check.passed).length;
    result.failed = result.checks.length - result.passed;
    if (process.env.DISCOVERY_ARTWORK_RESULT) await fs.writeFile(process.env.DISCOVERY_ARTWORK_RESULT, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
