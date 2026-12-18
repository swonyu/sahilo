// Streamio account viewport checks, 2026. GPL-2.0; see frontend/LICENSE.md.
// Real Chromium/component/styles/scale helper on loopback; synthetic account/profile GETs.
// No password submission, native device, provider, authentication or production acceptance.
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
    const evidence = process.env.WORKSPACE_ACCOUNT_VIEWPORT_OUTPUT;
    if (!evidence || !path.isAbsolute(evidence)) throw Error('Set a new absolute WORKSPACE_ACCOUNT_VIEWPORT_OUTPUT.');
    await fs.mkdir(evidence); // Refuse to overwrite evidence from another run.
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-account-viewport-'));
    const output = path.join(temp, 'fixture');
    const result = {
        startedAt: new Date().toISOString(),
        scope: 'Actual account component, modal/focus lock, App styles/fonts and interface scale; synthetic account/profile responses.',
        checks: [], sourceSha256: {}, requests: [], blockedRequests: [], exceptions: [], screenshots: [],
    };
    let browser, socket, server, send;
    const pending = new Map();
    const check = (name, passed, detail) => result.checks.push({ name, passed: Boolean(passed), detail });
    try {
        for (const name of [
            'src/App/WorkspaceAccount.js', 'src/App/WorkspaceAccount.less', 'src/App/styles.less',
            'src/App/RecoveryNotice.js', 'src/App/RecoveryNotice.less', 'src/App/recoveryNoticePolicy.js',
            'src/common/interfaceScale.ts', 'src/common/CONSTANTS.js', 'src/common/useWorkspaceAccess.ts',
            'src/common/workspaceAccessRequest.js', 'src/common/workspaceUiCopy.js',
            'src/router/Modal/Modal.js', 'src/router/ModalsContainerContext/ModalsContainerProvider.js',
            'src/router/styles.css', 'assets/fonts/PlusJakartaSans.ttf', 'assets/fonts/TwemojiFlags.woff2',
            'tests/workspaceAccountViewport.fixture.cjs', 'tests/workspaceAccountViewport.browser.cjs',
        ]) result.sourceSha256[name] = createHash('sha256').update(await fs.readFile(path.join(frontend, name))).digest('hex');
        const build = spawnSync(process.execPath, [path.join(__dirname, 'workspaceAccountViewport.fixture.cjs')], {
            env: { ...process.env, WORKSPACE_ACCOUNT_FIXTURE_OUTPUT: output }, encoding: 'utf8',
        });
        await fs.writeFile(path.join(evidence, 'fixture-build.log'), build.stdout + '\n' + build.stderr, { flag: 'wx' });
        if (build.status !== 0) throw Error('Fixture build failed:\n' + build.stdout + '\n' + build.stderr);
        const account = { accountId: 'c'.repeat(64), username: 'Fixture حساب', avatar: '', atlas: true };
        const profile = { ...account, owner: true, recovery: { verified: true, noticeKey: 'd'.repeat(64) },
            release: { label: 'Fixture release' } };
        server = http.createServer(async (req, res) => {
            const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
            result.requests.push({ method: req.method, path: pathname });
            res.setHeader('Cache-Control', 'no-store');
            if (req.method !== 'GET') { res.writeHead(405).end('Fixture is read-only'); return; }
            if (pathname === '/workspace-access.json' || pathname === '/account/profile.json') {
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify(pathname === '/workspace-access.json' ? account : profile));
                return;
            }
            if (pathname === '/favicon.ico') { res.writeHead(204).end(); return; }
            const fonts = {
                '/assets/fonts/PlusJakartaSans.ttf': ['assets/fonts/PlusJakartaSans.ttf', 'font/ttf'],
                '/assets/fonts/TwemojiFlags.woff2': ['assets/fonts/TwemojiFlags.woff2', 'font/woff2'],
            };
            const font = fonts[pathname];
            const name = pathname === '/' ? 'index.html' : pathname.slice(1);
            if (!font && !['index.html', 'fixture.js', 'fixture.css'].includes(name)) { res.writeHead(404).end(); return; }
            res.setHeader('Content-Type', font ? font[1] : name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html');
            try { res.end(await fs.readFile(font ? path.join(frontend, font[0]) : path.join(output, name))); }
            catch { res.writeHead(500).end(); }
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
        const key = async (name, reverse = false) => {
            const code = { Tab: 9, Enter: 13, Escape: 27 }[name];
            for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
                type, key: name, code: name, windowsVirtualKeyCode: code, modifiers: reverse ? 8 : 0,
                ...(name === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}),
            }, sessionId);
        };
        const tabTo = async (selector, reverse = false) => {
            for (let steps = 0; steps <= 18; steps++) {
                if (await evaluate('document.activeElement === document.querySelector(' + JSON.stringify(selector) + ')')) return steps;
                await key('Tab', reverse);
            }
            throw Error('Keyboard did not reach ' + selector);
        };
        const frame = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const controlState = selector => evaluate('(() => {' +
            'const el=document.querySelector(' + JSON.stringify(selector) + ');const panel=document.querySelector(".WorkspaceAccount__panel");' +
            'const r=el.getBoundingClientRect(),p=panel.getBoundingClientRect();const inset=Math.min(8,r.width/4,r.height/4);' +
            'const points=[[r.x+r.width/2,r.y+r.height/2],[r.left+inset,r.top+inset],[r.right-inset,r.bottom-inset]];' +
            'const hits=points.map(([x,y])=>{const hit=document.elementFromPoint(x,y);return hit===el||el.contains(hit)});' +
            'const full=r.top>=-0.75&&r.left>=-0.75&&r.bottom<=innerHeight+0.75&&r.right<=innerWidth+0.75;' +
            'const insidePanel=r.top>=p.top-0.75&&r.bottom<=p.bottom+0.75&&r.left>=p.left-0.75&&r.right<=p.right+0.75;' +
            'return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height,full,insidePanel,hits,focused:document.activeElement===el,' +
            'panel:{top:p.top,bottom:p.bottom,left:p.left,right:p.right,clientHeight:panel.clientHeight,scrollHeight:panel.scrollHeight,scrollTop:panel.scrollTop}};' +
            '})()');
        const outerState = () => evaluate('(() => {const e=document.scrollingElement;return {width:e.scrollWidth,clientWidth:e.clientWidth,height:e.scrollHeight,clientHeight:e.clientHeight,x:scrollX,y:scrollY}})()');
        const screenshot = async name => {
            const image = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
            const data = Buffer.from(image.data, 'base64');
            await fs.writeFile(path.join(evidence, name), data, { flag: 'wx' });
            result.screenshots.push({ file: name, sha256: createHash('sha256').update(data).digest('hex') });
        };
        const closeSelector = '.WorkspaceAccount__close';
        const summarySelector = '.WorkspaceAccount__section > summary';
        const saveSelector = '.WorkspaceAccount__primary';
        for (const [width, height] of [[668, 376], [390, 844], [820, 1180]]) {
            for (const scale of [100, 175]) {
                const name = width + 'x' + height + '-' + scale;
                try {
                    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
                    await send('Page.navigate', { url: origin + '/?scale=' + scale }, sessionId);
                    await waitFor('window.__ready === true');
                    await evaluate('document.fonts.ready');
                    const actualScale = await evaluate('({scale:window.__interfaceScale(),zoom:Number(getComputedStyle(document.documentElement).zoom),smallHeight:getComputedStyle(document.documentElement).getPropertyValue("--small-viewport-height"),width:innerWidth,height:innerHeight})');
                    check(name + ' uses the actual supported interface scale', actualScale.scale === scale / 100 && actualScale.zoom === scale / 100, actualScale);
                    await evaluate('document.getElementById("account-fixture-launcher").focus()');
                    await key('Enter');
                    await waitFor('!!document.querySelector("#account-username")');
                    await tabTo(summarySelector);
                    await key('Enter');
                    await waitFor('document.querySelector(".WorkspaceAccount__section").open');
                    await tabTo(closeSelector, true);
                    await frame();
                    const close = await controlState(closeSelector);
                    check(name + ' expanded account keeps Close fully visible and hit-testable',
                        close.full && close.insidePanel && close.hits.every(Boolean), close);
                    await screenshot(name + '-close.png');
                    const topOuter = await outerState();
                    const tabSteps = await tabTo(saveSelector);
                    await frame();
                    const save = await controlState(saveSelector);
                    check(name + ' keyboard scrolling reaches a fully visible Save control',
                        save.focused && save.full && save.insidePanel && save.hits.every(Boolean), { ...save, tabSteps });
                    await screenshot(name + '-save.png');
                    const saveOuter = await outerState();
                    check(name + ' keeps scrolling inside the account panel',
                        [topOuter, saveOuter].every(value => value.width <= value.clientWidth + 1 && value.height <= value.clientHeight + 1 && value.x === 0 && value.y === 0),
                        { topOuter, saveOuter });
                    await key('Escape');
                    await waitFor('!document.querySelector("[role=dialog]") && document.activeElement.id === "account-fixture-launcher"');
                    check(name + ' Escape closes and restores launcher focus', true);
                } catch (error) {
                    check(name + ' completes viewport interactions', false, error.stack || error.message);
                    await screenshot(name + '-failure.png').catch(() => {});
                }
            }
        }
        check('fixture attempted no account mutation', result.requests.every(request => request.method === 'GET'), result.requests);
        check('fixture made no non-loopback requests', result.blockedRequests.length === 0, result.blockedRequests);
        check('fixture has no uncaught browser exceptions', result.exceptions.length === 0, result.exceptions);
    } catch (error) {
        result.error = error.stack || error.message;
        check('runner completed intended browser checks', false, error.message);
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
        result.cleanup = { ownedBrowserStopped: !browser || browser.exitCode !== null || browser.signalCode !== null,
            loopbackServerClosed: !server?.listening, temporaryProfileRemoved: true };
    }
    result.finishedAt = new Date().toISOString();
    result.passed = result.checks.filter(check => check.passed).length;
    result.failed = result.checks.length - result.passed;
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
