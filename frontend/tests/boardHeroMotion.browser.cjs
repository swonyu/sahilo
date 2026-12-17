// Streamio mounted hero motion checks, 2026. GPL-2.0; see frontend/LICENSE.md.
// Real React/DOM interaction checks for BoardHero, using synthetic catalogue data and fake intervals.
// No provider calls, account data, playback, app build or physical-device claims.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
(async () => {
    if (!process.env.ROUTER_CHROME_BIN) throw Error('Set ROUTER_CHROME_BIN to installed Chromium.');
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-board-hero-'));
    const output = path.join(temp, 'fixture');
    let browser, socket, server;
    const requests = [], exceptions = [];
    try {
        const build = spawnSync(process.execPath, [path.join(__dirname, 'boardHeroMotion.fixture.cjs')], { env: { ...process.env, BOARD_HERO_FIXTURE_OUTPUT: output }, encoding: 'utf8' });
        if (build.status !== 0) throw Error(`Fixture build failed:\n${build.stdout}\n${build.stderr}`);
        server = http.createServer(async (req, res) => {
            const name = req.url.split('?')[0].replace(/^\//, '') || 'index.html';
            if (!['index.html', 'fixture.js', 'fixture.css'].includes(name)) { res.writeHead(404).end(); return; }
            res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html');
            res.end(await fs.readFile(path.join(output, name)));
        });
        server.listen(0, '127.0.0.1'); await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        browser = spawn(process.env.ROUTER_CHROME_BIN, ['--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${path.join(temp, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
        const endpoint = await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('Browser startup timeout')), 10000); let outputText = ''; browser.on('error', reject); browser.stderr.on('data', chunk => { outputText += chunk; const match = outputText.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } }); });
        socket = new WebSocket(endpoint); await once(socket, 'open');
        let pageTarget, sequence = 0; const pending = new Map();
        const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 10000); pending.set(id, { resolve, reject: error => reject(Error(`${method}: ${error.message}`)), timer }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
        socket.onmessage = ({ data }) => { const message = JSON.parse(data); if (message.id && pending.has(message.id)) { const job = pending.get(message.id); pending.delete(message.id); clearTimeout(job.timer); message.error ? job.reject(Error(JSON.stringify(message.error))) : job.resolve(message.result); } if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text); if (message.method === 'Fetch.requestPaused') { const { requestId, request } = message.params; if (request.url.startsWith(origin + '/')) void send('Fetch.continueRequest', { requestId }, message.sessionId); else { requests.push(request.url); void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, message.sessionId); } } };
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' }); pageTarget = targetId;
        await send('Target.setDiscoverTargets', { discover: true });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Runtime.enable', {}, sessionId); await send('Page.enable', {}, sessionId); await send('Network.enable', {}, sessionId);
        await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
        await send('Network.setBlockedURLs', { urls: ['https://*', 'http://example.invalid/*'] }, sessionId);
        await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
        const evaluate = async expression => { try { const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; } catch (error) { throw Error(`${error.message}; expression: ${expression}`); } };
        const waitFor = async expression => { const deadline = Date.now() + 5000; while (Date.now() < deadline) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 20)); } throw Error(`Timed out: ${expression}; state: ${await evaluate('location.href + " :: " + document.readyState + " :: " + document.body.innerText + " :: " + typeof window.__ready')}; exceptions: ${exceptions.join(' | ')}`); };
        const press = async (key, code, windowsVirtualKeyCode) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode }, sessionId); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode }, sessionId); };
        await send('Page.navigate', { url: `${origin}/` }, sessionId); await waitFor('window.__ready === true');
        const hero = "document.querySelector('[aria-roledescription=carousel]')";
        await waitFor('window.__intervals.size === 0 && !!document.querySelector(".BoardHero__placeholder")');
        await evaluate('window.__render(window.__items)');
        await waitFor(`!!(${hero} && ${hero}.querySelector('.BoardHero__rotation-control'))`);
        assert.equal(await evaluate('window.__intervals.size'), 0, 'empty-to-loaded hero stays paused while outside viewport');
        await evaluate('window.scrollTo(0, document.body.scrollHeight)');
        await waitFor('window.__intervals.size === 1');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__content h2').textContent`), 'Alpha Feature');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').getAttribute('aria-label')`), 'Pause slideshow');

        const axeSource = await fs.readFile(process.env.AXE_CORE_PATH || '/tmp/streamio-reading-a11y/node_modules/axe-core/axe.min.js', 'utf8');
        await evaluate(`Promise.all([...${hero}.querySelectorAll('.BoardHero__content')].flatMap(el=>el.getAnimations()).map(animation=>animation.finished.catch(()=>{})))`);
        await evaluate(axeSource);
        const accessibility = await evaluate(`axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}).then(({violations,passes,incomplete})=>({violations:violations.map(({id,impact,help,nodes})=>({id,impact,help,nodes:nodes.map(({target,summary,failureSummary})=>({target,summary,failureSummary}))})),passes:passes.length,incomplete:incomplete.map(({id,impact,help})=>({id,impact,help}))}))`);

        // Keyboard focus pauses. Space starts then pauses while the same button retains focus; Enter starts again.
        await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').focus()`);
        await waitFor('window.__intervals.size === 0');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').getAttribute('aria-label')`), 'Play slideshow');
        assert.equal(await evaluate(`getComputedStyle(${hero}.querySelector('.BoardHero__ambient')).animationPlayState`), 'paused');
        await press(' ', 'Space', 32);
        await waitFor('window.__intervals.size === 1');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').getAttribute('aria-label')`), 'Pause slideshow');
        assert.equal(await evaluate(`getComputedStyle(${hero}.querySelector('.BoardHero__ambient')).animationPlayState`), 'running');
        await press(' ', 'Space', 32);
        await waitFor('window.__intervals.size === 0');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').getAttribute('aria-label')`), 'Play slideshow');
        await press(' ', 'Space', 32);
        await waitFor('window.__intervals.size === 1');
        assert.equal(await evaluate('document.activeElement === document.querySelector(".BoardHero__rotation-control")'), true);
        await evaluate('window.__tick()');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__content h2').textContent`), 'Bravo Series', 'explicit play advances while the rotation control keeps keyboard focus');

        // Hover is transient and leaving resumes rotation.
        await evaluate(`${hero}.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,relatedTarget:document.body}))`);
        await waitFor('window.__intervals.size === 0');
        assert.equal(await evaluate(`getComputedStyle(${hero}.querySelector('.BoardHero__ambient')).animationPlayState`), 'paused');
        await evaluate(`${hero}.dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}))`);
        await waitFor('window.__intervals.size === 1');

        // Manual slide selection stops, and refresh preserves the selected item by stable content key.
        await evaluate(`${hero}.querySelector('[aria-label="Show Charlie Feature"]').click()`);
        await waitFor(`${hero}.querySelector('.BoardHero__content h2')?.textContent === 'Charlie Feature'`);
        assert.equal(await evaluate('window.__intervals.size'), 0);
        await evaluate('window.__render([window.__items[2], window.__items[0], window.__items[1]])');
        await waitFor(`${hero}.querySelector('.BoardHero__content h2')?.textContent === 'Charlie Feature'`);

        // Category changes keep explicit playback intent; visibility and intersection suppress work.
        await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').click()`);
        await waitFor('window.__intervals.size === 1');
        await evaluate(`${hero}.querySelector('[aria-label="Featured categories"] button:nth-child(2)').click()`);
        await waitFor('window.__intervals.size === 1');
        await evaluate('window.__setHidden(true)'); await waitFor('window.__intervals.size === 0');
        assert.equal(await evaluate(`getComputedStyle(${hero}.querySelector('.BoardHero__ambient')).animationPlayState`), 'paused');
        await evaluate('window.__setHidden(false)'); await waitFor('window.__intervals.size === 1');
        await evaluate('window.scrollTo(0, 0)'); await waitFor('window.__intervals.size === 0');
        assert.equal(await evaluate(`getComputedStyle(${hero}.querySelector('.BoardHero__ambient')).animationPlayState`), 'paused');
        await evaluate('window.scrollTo(0, document.body.scrollHeight)'); await waitFor('window.__intervals.size === 1');

        // Reduced motion removes non-essential movement and defaults rotation to stopped.
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, sessionId);
        await evaluate('window.__setReducedMotion(true)'); await waitFor('window.__intervals.size === 0');
        assert.equal(await evaluate(`${hero}.querySelector('.BoardHero__rotation-control').getAttribute('aria-label')`), 'Play slideshow');
        assert.equal(await evaluate(`getComputedStyle(${hero}.querySelector('.BoardHero__ambient')).animationName`), 'none');
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, sessionId);
        await evaluate('window.__setReducedMotion(false)'); await waitFor('window.__intervals.size === 0', 'reduced motion clearing must not unexpectedly restart');

        // Check control geometry and RTL logical positioning at a phone and tablet viewport.
        const measureLayout = async (width, height, mobile, direction = 'ltr') => {
            await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
            await evaluate(`document.documentElement.dir=${JSON.stringify(direction)};window.scrollTo(0,document.body.scrollHeight)`);
            await evaluate('new Promise(requestAnimationFrame)');
            return evaluate(`(()=>{const el=${hero},r=el.getBoundingClientRect(),c=el.querySelector('.BoardHero__rotation-control').getBoundingClientRect(),d=el.querySelector('.BoardHero__dots').getBoundingClientRect(),g=el.querySelector('.BoardHero__categories').getBoundingClientRect(),buttons=[...el.querySelectorAll('.BoardHero__categories button')].map(x=>x.getBoundingClientRect()),area=(a,b)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)),items=buttons.map((b,i)=>({control:'rotation/category '+i,area:area(c,b)})).filter(x=>x.area>0);return {viewport:{width:innerWidth,height:innerHeight,direction:document.documentElement.dir},hero:{left:r.left,right:r.right},rotation:{left:c.left,right:c.right,top:c.top,bottom:c.bottom},categories:{left:g.left,right:g.right,top:g.top,bottom:g.bottom},dots:{left:d.left,right:d.right,top:d.top,bottom:d.bottom},overlapArea:{rotationCategories:items.reduce((sum,x)=>sum+x.area,0),rotationDots:area(c,d),categoriesDots:area(g,d),rotationCategoryDetails:items},scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth}})()`);
        };
        const smallPhoneLayout = await measureLayout(320, 720, true);
        const phoneLayout = await measureLayout(390, 844, true);
        const tabletLayout = await measureLayout(820, 1180, true);
        const rtlLayout = await measureLayout(390, 844, true, 'rtl');
        for (const [name, layout] of [['320px phone', smallPhoneLayout], ['390px phone', phoneLayout], ['tablet', tabletLayout], ['RTL phone', rtlLayout]]) {
            assert.ok(layout.rotation.left >= layout.hero.left && layout.rotation.right <= layout.hero.right, `${name}: rotation control fits hero`);
            assert.ok(layout.dots.left >= layout.hero.left && layout.dots.right <= layout.hero.right, `${name}: slide controls fit hero`);
            assert.equal(layout.scrollWidth, layout.clientWidth, `${name}: no horizontal overflow`);
            assert.deepEqual(layout.overlapArea, { ...layout.overlapArea, rotationCategories: 0, rotationDots: 0, categoriesDots: 0, rotationCategoryDetails: [] }, `${name}: controls do not overlap`);
        }
        assert.ok(rtlLayout.rotation.left < (rtlLayout.hero.left + rtlLayout.hero.right) / 2, 'RTL rotation button follows inline-end to the left side');
        assert.equal(accessibility.violations.length, 0, `axe WCAG A/AA violations: ${JSON.stringify(accessibility.violations)}`);
        assert.deepEqual(exceptions, []);
        assert.ok(requests.every(url => url.startsWith(origin + '/')), `external requests blocked: ${requests.join(', ')}`);
        console.log(JSON.stringify({ browser: (await send('Browser.getVersion')).product, checks: ['empty-to-loaded observer', 'default autoplay', 'keyboard focus pause', 'focused Space Play/Pause/Play', 'hover pause/restart', 'manual selection', 'refresh identity', 'category persistence', 'page visibility', 'offscreen pause', 'reduced motion', 'axe WCAG A/AA', '320x720 and 390x844 phone, 820x1180 tablet, and RTL control geometry'], accessibility, layouts: { smallPhone: smallPhoneLayout, phone: phoneLayout, tablet: tabletLayout, rtlPhone: rtlLayout }, externalRequests: requests, exceptions, limits: 'Synthetic catalogue; mounted real BoardHero and React in headless Chromium. No physical phone/iPad or production-provider test.' }, null, 2));
    } finally {
        socket?.close(); browser?.kill(); if (browser && browser.exitCode === null) await once(browser, 'exit');
        if (server) await new Promise(resolve => server.close(resolve)); await fs.rm(temp, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
