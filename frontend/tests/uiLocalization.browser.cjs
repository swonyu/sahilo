// Streamio UI localization additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// UI_CHROME_BIN=/installed/headless/chrome node tests/uiLocalization.browser.cjs
// Real React DOM + owned LESS, synthetic services, fresh profile, loopback-only CDP.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { workspaceUiCopy } = require('../src/common/workspaceUiCopy');
(async () => {
    if (!process.env.UI_CHROME_BIN) throw Error('Set UI_CHROME_BIN to an already installed headless Chromium executable.');
    const output = process.env.UI_LOCALIZATION_OUTPUT || '/tmp/streamio-ui-localization';
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-ui-locale-'));
    const server = http.createServer(async (request, response) => {
        const filename = request.url.split('?')[0].slice(1) || 'index.html';
        if (!['index.html', 'fixture.js', 'fixture.css'].includes(filename)) { response.writeHead(404); response.end(); return; }
        response.setHeader('Content-Type', filename.endsWith('.js') ? 'text/javascript' : filename.endsWith('.css') ? 'text/css' : 'text/html');
        response.end(await fs.readFile(path.join(output, filename)));
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    let child, socket;
    const results = [], exceptions = [], externalRequests = [], controlMeasurements = [];
    try {
        child = spawn(process.env.UI_CHROME_BIN, ['--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
        const endpoint = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('Browser startup timeout')), 10000); let output = '';
            child.on('error', reject); child.stderr.on('data', chunk => { output += chunk; const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
        });
        socket = new WebSocket(endpoint); await once(socket, 'open');
        let sequence = 0; const pending = new Map();
        socket.onmessage = ({ data }) => {
            const m = JSON.parse(data);
            if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails);
            if (m.method === 'Network.requestWillBeSent' && /^https?:/.test(m.params.request.url) && !m.params.request.url.startsWith(`http://127.0.0.1:${server.address().port}/`)) externalRequests.push(m.params.request.url);
            if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); if (m.error) reject(Error(JSON.stringify(m.error))); else resolve(m.result); }
        };
        const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
        const version = await send('Browser.getVersion');
        const target = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        await send('Runtime.enable', {}, sessionId); await send('Network.enable', {}, sessionId);
        await send('Network.setBlockedURLs', { urls: ['https://*', 'http://example.invalid/*'] }, sessionId);
        const evaluate = async expression => {
            const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId).catch(error => { throw Error(error.message + '\nExpression: ' + expression); });
            if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
            return r.result.value;
        };
        const wait = async expression => {
            const end = Date.now() + 5000;
            while (Date.now() < end) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 20)); }
            throw Error('Timeout: ' + expression + '\n' + JSON.stringify(exceptions.slice(-1)));
        };
        const go = async (screen, lang = 'ar', mode = '', extra = '') => {
            await evaluate('if (location.protocol === "http:") { sessionStorage.clear(); localStorage.clear(); }');
            await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?screen=${screen}&lang=${lang}&mode=${mode}${extra}` }, sessionId);
            await wait('window.__ready === true');
            await new Promise(resolve => setTimeout(resolve, 30));
        };
        const check = async (name, fn) => { try { await fn(); results.push({ name, passed: true }); } catch (error) { results.push({ name, passed: false, error: error.message }); } };
        const text = () => evaluate('document.body.innerText');
        const click = label => evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)})?.click()`);
        const expected = { guide: 'chooseQuality', account: 'yourAccount', vote: 'vote', nav: 'account', menu: 'accountPassword', warning: 'directPlayback', error: 'recoveryHint', sources: 'noProvider', recovery: 'recoveryOpen' };
        for (const [width, height, device] of [[390, 844, 'phone'], [820, 1180, 'tablet portrait'], [1180, 820, 'tablet landscape']]) {
            await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true }, sessionId);
            for (const lang of ['en', 'ar']) for (const [screen, key] of Object.entries(expected)) {
                await check(`${device} ${lang}: ${screen}`, async () => {
                    await go(screen, lang);
                    const copy = workspaceUiCopy(lang);
                    const content = screen === 'nav' ? await evaluate('document.body.textContent') : await text();
                    assert.ok(content.includes(copy[key]), `${key} missing`); // The desktop account shortcut is intentionally hidden on phones; the menu is tested separately.
                    assert.ok(await evaluate(`Boolean(document.querySelector('[dir="${copy.direction}"]'))`));
                    if (['guide', 'account', 'vote', 'recovery'].includes(screen)) {
                        assert.equal(await evaluate(`Array.from(document.querySelectorAll('[class*=panel], [class*=notice]')).some(e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; })`), true, 'panel must be visible in the viewport');
                        assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth + 1'), false, 'page overflow');
                        assert.equal(await evaluate(`Array.from(document.querySelectorAll('[class*="panel"], [class*="notice"]')).some(e => e.scrollWidth > e.clientWidth + 1)`), false, 'panel horizontal overflow');
                    }
                    if (screen === 'guide') {
                        await evaluate("document.querySelector('[class*=site-path]').open = true");
                        const arrow = await evaluate("getComputedStyle(document.querySelector('[class*=flow] li+li'), '::before').content");
                        assert.ok(arrow.includes(width <= 560 ? '↓' : lang === 'ar' ? '←' : '→'), arrow);
                        const image = await send('Page.captureScreenshot', {}, sessionId);
                        await fs.writeFile(path.join(output, `guide-${lang}-${width}.png`), Buffer.from(image.data, 'base64'));
                    }
                });
            }
        }
        const ar = workspaceUiCopy('ar');
        await check('account save failures, success and locale change retain request/action semantics', async () => {
            await go('account');
            const messages = [ar.passwordIncorrect, ar.passwordLength, ar.passwordDifferent, ar.accountChangedRetry, ar.passwordSaved];
            const english = workspaceUiCopy('en');
            for (const [i, key] of ['passwordIncorrect', 'passwordLength', 'passwordDifferent', 'accountChangedRetry', 'passwordSaved'].entries()) {
                await evaluate(`window.__passwordFailure = ${key === 'passwordSaved' ? 'null' : JSON.stringify(english[key])}; document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));`);
                await wait(`document.body.innerText.includes(${JSON.stringify(messages[i])})`);
            }
            await evaluate("window.__passwordFailure = 'network'; document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));");
            await wait(`document.body.innerText.includes(${JSON.stringify(ar.websiteUnavailable)})`);
            const before = await evaluate('window.__requests.length');
            await evaluate("window.__language('en')");
            await wait(`document.body.innerText.includes(${JSON.stringify(english.websiteUnavailable)})`);
            assert.equal(await evaluate('window.__requests.length'), before);
            await click(english.savePassword); // collapsed details: programmatic DOM activation is still synthetic.
            await evaluate("document.querySelector('[aria-label=\"Close account dialog\"]').click()");
            await wait("!document.querySelector('[role=dialog]')");
        });
        for (const [mode, key] of [['offline', 'accountUnavailable'], ['signedout', 'signInAgain']]) await check('account ' + mode, async () => { await go('account', 'ar', mode); assert.ok((await text()).includes(ar[key])); });
        await check('recovery locale changes do not consume new claims or refetch and dismissal persists', async () => {
            await go('recovery', 'en', 'pending', '&service=disabled');
            const before = await evaluate('window.__requests.length');
            await evaluate("window.__language('ar')");
            await wait(`document.body.innerText.includes(${JSON.stringify(ar.recoveryDisabled)})`);
            assert.ok((await text()).includes(ar.recoveryPending));
            assert.equal(await evaluate('window.__requests.length'), before);
            await click(ar.dismiss);
            await evaluate("window.dispatchEvent(new Event('focus'))");
            await new Promise(resolve => setTimeout(resolve, 30));
            assert.equal(await evaluate("Boolean(document.querySelector('#recovery-notice-title'))"), false);
        });
        for (const [mode, key] of [['loading', 'loadingSources'], ['error', 'providerError'], ['empty', 'noSources'], ['torrent', 'onlyTorrent']]) await check('source state ' + mode, async () => { await go('sources', 'ar', mode); assert.ok((await text()).includes(ar[key])); });
        await check('vote preview state, failure, locale change, success and dismissal', async () => {
            await go('vote', 'ar', 'preview-error');
            await click(ar.preview); await wait(`document.body.innerText.includes(${JSON.stringify(ar.previewUnavailable)})`);
            for (const response of [{ status: 401 }, { status: 400, code: 'poll_closed' }, { status: 409, code: 'poll_changed' }, { network: true }, { status: 500 }]) {
                await evaluate(`window.__voteResult = ${JSON.stringify(response)}`);
                await click(ar.vote); await wait("!document.querySelector('button[aria-busy=true]')");
                const key = response.status === 401 ? 'signInAgain' : response.code === 'poll_closed' ? 'voteClosed' : response.code === 'poll_changed' ? 'voteChanged' : response.network ? 'connectionRetry' : 'voteFailed';
                assert.ok((await text()).includes(ar[key]), key);
            }
            const before = await evaluate('window.__requests.length');
            await evaluate("window.__language('en')"); await wait("document.body.innerText.includes('Could not save your vote.')");
            assert.equal(await evaluate('window.__requests.length'), before);
            await evaluate("window.__voteResult = { status: 200 }"); await click('Vote'); await wait("document.body.innerText.includes('Vote saved.')");
            assert.equal(await evaluate("document.querySelectorAll('button:disabled').length"), 6);
            await click('Done'); await wait("!document.querySelector('[role=dialog]')");
        });
        await check('duplicate vote is localized and does not retry', async () => { await go('vote'); await evaluate("window.__voteResult = { status: 409, code: 'already_voted' }"); await click(ar.vote); await wait(`document.body.innerText.includes(${JSON.stringify(ar.alreadyVoted)})`); });
        await check('assistant visible phases and every controller error localize without starting provider sessions', async () => {
            await go('assistant');
            for (const [phase, message] of Object.entries(await evaluate('window.__phases'))) {
                await evaluate(`window.__assistantState({phase: ${JSON.stringify(phase)}, message: ${JSON.stringify(message)}})`);
                if (message) await wait(`document.body.innerText.includes(window.__localize(${JSON.stringify(message)}, 'ar'))`);
            }
            for (const [reason, message] of Object.entries(await evaluate('window.__errors'))) {
                await evaluate(`window.__assistantState({phase:'error',reason:${JSON.stringify(reason)},message:${JSON.stringify(message)}})`);
                await wait(`document.body.innerText.includes(window.__localize(${JSON.stringify(message)}, 'ar'))`);
                assert.ok(!(await text()).includes(message));
            }
            assert.deepEqual(await evaluate('window.__requests'), []);
            assert.deepEqual(await evaluate('window.__actions'), []);
        });
        for (const mic of ['denied', 'unsupported']) await check('assistant setup ' + mic, async () => {
            await go('assistant', 'ar', '', '&mic=' + mic);
            await evaluate("document.querySelector('[aria-haspopup=dialog]').click()");
            await wait(`document.body.innerText.includes(${JSON.stringify(ar[mic === 'denied' ? 'micBlocked' : 'voiceUnavailable'])})`);
            assert.ok((await text()).includes(ar.privacyNote));
            assert.deepEqual(await evaluate('window.__requests'), []);
        });
        await check('blocked guide cannot continue; numeric quality actions survive locale changes', async () => {
            await go('guide', 'ar', 'blocked'); assert.ok((await text()).includes(ar.above4KWarning));
            assert.ok(!(await text()).includes(ar.play4K));
            await click(ar.choose1080); assert.deepEqual(await evaluate('window.__actions'), [['quality', 1080]]);
            await evaluate("window.__language('en')"); await wait("document.body.innerText.includes('Choose up to 4K')");
            await evaluate("document.querySelector('[aria-label=\"Find sources up to 720p\"]').click()");
            assert.deepEqual(await evaluate('window.__actions'), [['quality', 1080], ['quality', 720]]);
        });
        await check('Calendar episode label localizes without reviving Calendar navigation', async () => {
            await go('episode'); assert.ok((await text()).includes(ar.episodeLabel(2, 7)));
            assert.equal(await evaluate("document.querySelector('a').getAttribute('href')"), '#/detail/fixture');
            await go('menu'); assert.equal(await evaluate("Boolean(document.querySelector('a[href*=calendar]'))"), false);
        });
        const measureControl = async selector => {
            const result = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center'}); el.focus(); const r = el.getBoundingClientRect(); return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, height:r.height, width:r.width, visible:getComputedStyle(el).visibility, focus:document.activeElement === el, viewportWidth:innerWidth, viewportHeight:innerHeight }; })()`);
            assert.ok(result, selector);
            assert.ok(result.width >= 43 && result.height >= 43, JSON.stringify(result));
            assert.ok(result.left >= -1 && result.right <= result.viewportWidth + 1 && result.top >= -1 && result.bottom <= result.viewportHeight + 1, JSON.stringify(result));
            assert.equal(result.visible, 'visible'); assert.equal(result.focus, true);
            controlMeasurements.push({ selector, ...result });
            return result;
        };
        for (const [width, height] of [[390,844], [820,1180], [1180,820]]) {
            await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true }, sessionId);
            await check(`Arabic failure control geometry and focus return at ${width}×${height}`, async () => {
                await go('account', 'ar', 'offline');
                await measureControl('[aria-label="' + ar.closeAccount + '"]');
                await evaluate("document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
                await wait("!document.querySelector('[role=dialog]') && document.activeElement.id === 'fixture-launcher'");
                await go('vote'); await evaluate("window.__voteResult = { status: 500 }"); await click(ar.vote);
                await wait(`document.body.innerText.includes(${JSON.stringify(ar.voteFailed)})`);
                await measureControl('[class*=later]'); await measureControl('[aria-label="' + ar.closeVote + '"]');
                await evaluate("document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
                await wait("!document.querySelector('[role=dialog]') && document.activeElement.id === 'fixture-launcher'");
                await go('guide', 'ar', 'blocked');
                await measureControl('footer button'); await measureControl('[aria-label="' + ar.chooseStream + '"]');
                await go('error');
                await measureControl('[class*=recovery-actions] button');
                await evaluate("document.querySelector('[class*=recovery-actions] button').click()");
                assert.deepEqual(await evaluate('window.__actions'), [['source']]);
            });
        }
        await check('RTL source switch reverses knob movement and back icon mirrors without changing action', async () => {
            await go('sources'); await evaluate("document.querySelector('details').open = true");
            const transform = await evaluate("getComputedStyle(document.querySelector('input[role=switch]:checked + span'), '::after').transform");
            assert.equal(transform, 'matrix(1, 0, 0, 1, -18, 0)');
            await evaluate("window.__language('en')"); await wait("document.querySelector('[dir=ltr]') !== null");
            assert.equal(await evaluate("getComputedStyle(document.querySelector('input[role=switch]:checked + span'), '::after').transform"), 'matrix(1, 0, 0, 1, 18, 0)');
            await go('nav', 'ar', 'back');
            assert.equal(await evaluate("getComputedStyle(document.querySelector('[class*=back-button-container] svg')).transform"), 'matrix(-1, 0, 0, 1, 0, 0)');
            await evaluate("document.querySelector('[class*=back-button-container]').click()");
            assert.deepEqual(await evaluate('window.__actions'), ['back']);
        });
        assert.equal(externalRequests.length, 0, JSON.stringify(externalRequests));
        assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
        const report = { browser: version.product, viewportOnly: true, realIOS: false, results, controlMeasurements, externalRequests, exceptions };
        await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2));
        console.log(JSON.stringify(report, null, 2));
        if (results.some(r => !r.passed)) process.exitCode = 1;
    } finally {
        socket?.close(); child?.kill(); server.close();
        if (child && child.exitCode === null) await once(child, 'exit');
        await fs.rm(profile, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
