// Streamio real HashRouter/Button navigation regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Set ROUTER_CHROME_BIN to an installed Chromium; no dependency installation or provider IO.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const webpack = require('webpack');
const root = path.join(__dirname, '..');
(async () => {
    if (!process.env.ROUTER_CHROME_BIN) throw Error('Set ROUTER_CHROME_BIN to installed Chromium.');
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-router-browser-'));
    let browser, socket, server;
    const results = [], externalRequests = [], exceptions = [], popups = [], requestedNavigations = [];
    try {
        const entry = path.join(temp, 'entry.js');
        await fs.writeFile(entry, `const React=require('react');const {createRoot}=require('react-dom/client');
const {HashRouter,Link,useNavigate,useLocation}=require('react-router-dom');
const Button=require(${JSON.stringify(path.join(root, 'src/components/Button/Button.tsx'))}).default;
const useOrigin=require(${JSON.stringify(path.join(root, 'src/router/useNavigateWithOrigin.ts'))}).default;
function Fixture(){const nav=useNavigate();const loc=useLocation();const {navigateWithOrigin}=useOrigin();const [href,setHref]=React.useState('#/detail/movie/tt123');
window.__setHref=setHref;window.__navigate=navigateWithOrigin;window.__path=loc.pathname;window.__ready=true;
const click=e=>{if(!e.defaultPrevented&&e.button===0&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){e.preventDefault();navigateWithOrigin(href)}};
return React.createElement('div',null,React.createElement(Button,{href,onClick:click,style:{display:'block',width:180,height:48},id:'target'},'Provider title'),React.createElement('button',{id:'back',onClick:()=>nav(-1)},'Back'),React.createElement(Link,{id:'unpatched-control',to:'//example.invalid/control'},'Control'))}
createRoot(document.getElementById('root')).render(React.createElement(HashRouter,null,React.createElement(Fixture)));`);
        const cssLoader = path.join(temp, 'empty-css.cjs');
        await fs.writeFile(cssLoader, 'module.exports=function(){return "module.exports={}"};');
        await new Promise((resolve, reject) => {
            const compiler = webpack({ mode: 'development', devtool: false, context: root, entry,
                output: { path: temp, filename: 'fixture.js' },
                resolve: { extensions: ['.js', '.tsx', '.ts', '.json'], modules: [path.join(root, 'node_modules'), 'node_modules'] },
                resolveLoader: { modules: [path.join(root, 'node_modules'), 'node_modules'] },
                module: { rules: [{ test: /\.tsx?$/, use: { loader: 'ts-loader', options: { transpileOnly: true, configFile: path.join(root, 'tsconfig.json') } } }, { test: /\.less$/, use: cssLoader }] }, performance: false },
            (error, stats) => { compiler.close(() => {}); if (error || stats.hasErrors()) reject(error || Error(stats.toString({ all: false, errors: true }))); else resolve(); });
        });
        await fs.writeFile(path.join(temp, 'index.html'), '<!doctype html><div id="root"></div><script src="/fixture.js"></script>');
        server = http.createServer(async (req, res) => {
            const name = req.url.split('?')[0] === '/fixture.js' ? 'fixture.js' : 'index.html';
            res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : 'text/html');
            res.end(await fs.readFile(path.join(temp, name)));
        });
        server.listen(0, '127.0.0.1'); await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        browser = spawn(process.env.ROUTER_CHROME_BIN, ['--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${path.join(temp, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
        const endpoint = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('Browser startup timeout')), 10000); let output = '';
            browser.on('error', reject); browser.stderr.on('data', chunk => { output += chunk; const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
        });
        socket = new WebSocket(endpoint); await once(socket, 'open');
        let mainTarget;
        let sequence = 0; const pending = new Map();
        const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 10000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
        socket.onmessage = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id && pending.has(message.id)) { const p = pending.get(message.id); pending.delete(message.id); clearTimeout(p.timer); if (message.error) p.reject(Error(JSON.stringify(message.error))); else p.resolve(message.result); }
            if (message.method === 'Target.targetCreated' && message.params.targetInfo.type === 'page' && message.params.targetInfo.targetId !== mainTarget) {
                void send('Target.closeTarget', { targetId: message.params.targetInfo.targetId }).catch(() => {});
            }
            if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text);
            if (message.method === 'Page.windowOpen') popups.push(message.params.url);
            if (message.method === 'Page.frameRequestedNavigation') requestedNavigations.push({ url: message.params.url, disposition: message.params.disposition });
            if (message.method === 'Fetch.requestPaused') {
                const { requestId, request } = message.params;
                if (!request.url.startsWith(origin + '/')) { externalRequests.push(request.url); void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, message.sessionId); }
                else void send('Fetch.continueRequest', { requestId }, message.sessionId);
            }
        };
        const version = await send('Browser.getVersion');
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        mainTarget = targetId;
        await send('Target.setDiscoverTargets', { discover: true });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Runtime.enable', {}, sessionId); await send('Page.enable', {}, sessionId);
        await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
        await send('Network.enable', {}, sessionId);
        await send('Network.setBlockedURLs', { urls: ['https://*', 'http://example.invalid/*'] }, sessionId);
        const evaluate = async expression => { const value = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId); if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text); return value.result.value; };
        const wait = async expression => { const deadline = Date.now() + 4000; while (Date.now() < deadline) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 20)); } throw Error(`Timed out: ${expression}`); };
        void send('Page.navigate', { url: `${origin}/#/board` }, sessionId).catch(() => {}); await wait('window.__ready===true');
        assert.equal(await evaluate("document.querySelector('#unpatched-control').getAttribute('href')"), '//example.invalid/control', 'positive control must demonstrate actual external Link href');
        const attackInputs = ['#//example.invalid/x', '#/\\example.invalid/x', '/\\example.invalid/x', '\\/example.invalid/x'];
        for (const href of attackInputs) {
            for (const [gesture, button, modifiers] of [['normal', 'left', 0], ['ctrl', 'left', 2], ['meta', 'left', 4], ['shift', 'left', 8], ['middle', 'middle', 0]]) {
                await evaluate(`window.__navigate('/board');window.__setHref(${JSON.stringify(href)});`);
                await wait("window.__path==='/board' && document.querySelector('#target').getAttribute('href')==='#/'");
                const box = await evaluate("(()=>{const r=document.querySelector('#target').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
                await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...box, button, buttons: button === 'middle' ? 4 : 1, clickCount: 1, modifiers }, sessionId);
                await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...box, button, buttons: 0, clickCount: 1, modifiers }, sessionId);
                await new Promise(resolve => setTimeout(resolve, 70));
                assert.equal(await evaluate('location.origin'), origin, `${gesture}: ${href}`);
                assert.equal(await evaluate("document.querySelector('#target').getAttribute('href')"), '#/');
                if (gesture === 'normal') assert.equal(await evaluate('window.__path'), '/');
                results.push({ href, gesture, passed: true, route: await evaluate('window.__path') });
            }
        }
        await evaluate("window.__navigate('/board');window.__setHref('#/detail/movie/tt123');");
        await wait("document.querySelector('#target').getAttribute('href')==='#/detail/movie/tt123' && window.__path==='/board'");
        await evaluate("document.querySelector('#target').click()"); await wait("window.__path==='/detail/movie/tt123'");
        await evaluate("document.querySelector('#back').click()"); await wait("window.__path==='/board'");
        results.push({ name: 'normal leading-# detail navigation and Back', passed: true });
        assert.deepEqual(externalRequests, []); assert.deepEqual(exceptions, []);
        assert.ok(requestedNavigations.every(item => item.url.startsWith(origin + '/')), 'all attempted popup/document destinations must remain local');
        const report = { browser: version.product, reactRouter: require('react-router-dom/package.json').version, realHashRouterAndButton: true, positiveControlExternalHref: '//example.invalid/control', externalNetworkBlocked: true, popupsBlocked: true, externalRequests, popupAttempts: popups, requestedNavigations, exceptions, results, limits: 'Synthetic provider hrefs; real Button/HashRouter and hook, MetaItem ordinary-click predicate reproduced. No production account, provider, playback, physical device or full app acceptance.' };
        if (process.env.ROUTER_BROWSER_REPORT) await fs.writeFile(process.env.ROUTER_BROWSER_REPORT, JSON.stringify(report, null, 2) + '\n');
        console.log(JSON.stringify(report, null, 2));
    } finally {
        socket?.close(); browser?.kill();
        if (browser && browser.exitCode === null) await once(browser, 'exit');
        if (server) await new Promise(resolve => server.close(resolve));
        await fs.rm(temp, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
