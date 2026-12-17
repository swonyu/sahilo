import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(process.env.MANGA_CLIENT_SOURCE || new URL('./manga/app.js', import.meta.url), 'utf8');
const toolsSource = await readFile(new URL('./manga/reader-tools.js', import.meta.url), 'utf8');
const settingsSource = await readFile(new URL('./manga/reader-settings.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
// Minimal DOM simulation, deliberately stringifying non-node append arguments as the DOM does.
// This is not browser rendering or visual QA. No network, process or filesystem is exposed to app code.
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.attrs = {}; this.value = ''; this.style = { setProperty(name, value) { this[name] = value; } }; this.dataset = {}; }
  toString() { return '[object HTMLElement]'; }
  append(...nodes) { this.children.push(...nodes.map(node => node instanceof Element ? node : String(node))); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  set textContent(value) { this.children = [String(value)]; }
  get textContent() { return this.children.map(child => child instanceof Element ? child.textContent : child).join(''); }
  get options() { return this.children; }
  getAttribute(key) { return this.attrs[key] ?? null; }
  setAttribute(key, value) { this.attrs[key] = String(value); if (key === 'value') this.value = String(value); if (['hidden', 'disabled', 'checked'].includes(key)) this[key] = true; }
  removeAttribute(key) { delete this.attrs[key]; if (['hidden', 'disabled', 'checked'].includes(key)) this[key] = false; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, fields = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...fields }); }
  focus(options) { this.focused = true; this.focusOptions = options; }
  scrollIntoView(options) { this.scrollOptions = options; this.scrollCount = (this.scrollCount || 0) + 1; }
  reset() { this.resetCount = (this.resetCount || 0) + 1; }
  click() { this.clicked = true; this.dispatch('click'); }
  remove() {}
  querySelector(selector) { return find(this, node => selector.startsWith('.') ? node.className === selector.slice(1) : node.tag === selector); }
  cloneNode() { const node = new Element(this.tag); node.className = this.className; node.children = this.children.map(child => child instanceof Element ? child.cloneNode() : child); return node; }
}
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) { if (child instanceof Element) { const match = find(child, predicate); if (match) return match; } } }
const provider = { id: 'mangaupdates', name: 'MangaUpdates', home: 'https://www.mangaupdates.com', terms: 'https://www.mangaupdates.com/about', readerAllowed: false,
  defaults: { query: '', genre: '', sort: 'auto', kind: '', status: '' },
  filters: { genres: ['Action'], sorts: [{ value: 'auto', label: 'Recommended' }, { value: 'title', label: 'Title' }], kinds: [{ value: '', label: 'All types' }, { value: 'Manhwa', label: 'Manhwa' }], statuses: [{ value: '', label: 'All statuses' }, { value: 'completed', label: 'Completed' }] } };
const secondProvider = { ...provider, id: 'other', name: 'Other test catalogue', defaults: { query: 'second', genre: 'Drama', sort: 'title', kind: '', status: '' }, filters: { ...provider.filters, genres: ['Drama'], sorts: [{ value: 'title', label: 'Title' }], kinds: [], statuses: [] } };
const defaultPreferences = { defaultSource: 'mangaupdates', sources: {} };
const searchUrl = (q = '', page = 1, values = {}) => `/manga/api/search?${new URLSearchParams({ source: 'mangaupdates', page: String(page), q, genre: '', sort: 'auto', kind: '', status: '', ...values })}`;
const home = { genres: ['Action'], trending: [], popular: [], newReleases: [] };
const item = { id: 'mu-1', title: 'Example', titles: { english: 'English name', romaji: 'Romanized name', native: 'Original title', alternatives: [] }, kind: 'Manga', reading: [], genres: [], source: 'mangaupdates', sourceUrl: 'https://www.mangaupdates.com/series/1' };
async function fixture(hash = '#/discover', owner = false, config = {}) {
  const nodes = Object.fromEntries(['view', 'status', 'search-form', 'q', 'genre', 'card', 'source', 'sort', 'kind', 'publication-status', 'default-source', 'save-defaults', 'reset-defaults', 'preferences-status', 'source-info'].map(id => [id, new Element(id)]));
  nodes.genre.append(new Element('option'));
  const template = new Element('li'); const anchor = new Element('a'); template.append(anchor);
  for (const [tag, name] of [['div', 'cover'], ['img', ''], ['span', 'card-title'], ['span', 'card-meta']]) { const node = new Element(tag); node.className = name; anchor.append(node); }
  nodes.card.content = { firstElementChild: template };
  const requests = []; const listeners = {};
  const storage = config.storage || new Map();
  const window = { location: { hash, assign() {} }, setTimeout:()=>0, clearTimeout(){}, setInterval:()=>0, clearInterval(){}, addEventListener(type, fn) { listeners[type] = fn; }, removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; }, localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) } };
  if (config.viewport) { window.innerHeight = config.viewport.height; window.getComputedStyle = () => ({ top: '8px' }); }
  if (config.ResizeObserver) window.ResizeObserver = config.ResizeObserver;
  if (config.embed) window.streamioMangaEmbed = config.embed;
  if (config.downloadStore) window.StreamioDownloads = {create: () => config.downloadStore};
  if (config.webtoon) window.StreamioWebtoon = config.webtoon;
  if (config.position) window.StreamioReaderPosition = config.position;
  if (config.lang) window.location.search = `?lang=${config.lang}`;
  const context = vm.createContext({ URL, Blob, URLSearchParams, AbortController, window, document: { documentElement: new Element('html'), getElementById: id => nodes[id], createElement: tag => new Element(tag), querySelectorAll: () => [] }, fetch(url, options) { if(url==='/manga/api/session' && config.downloadStore && requests.some(r=>r.url===url&&r.settled)){requests.push({url,options,settled:true});return Promise.resolve({ok:true,status:200,json:async()=>({downloadScope:config.currentDownloadScope||'a'.repeat(64)})});} return new Promise((resolve, reject) => requests.push({ url, options, settled: false, fail(error) { this.settled = true; reject(error); }, answerFile(bytes) { this.settled = true; resolve(new Response(bytes,{headers:{'content-type':'application/vnd.comicbook+zip','content-disposition':'attachment; filename="book-1.cbz"'}})); }, answer(body, status = 200) { this.settled = true; resolve({ status, ok: status < 400, json: async () => body }); } })); } });
  vm.runInContext(settingsSource, context, { timeout: 1000 });
  vm.runInContext(toolsSource, context, { timeout: 1000 });
  vm.runInContext(source, context, { timeout: 1000 });
  const pending = (url, method = 'GET') => { const req = requests.find(r => !r.settled && r.url === url && (r.options.method || 'GET') === method); assert(req, `Missing ${method} ${url}`); return req; };
  pending('/manga/api/session').answer({ owner, accountId: 'a'.repeat(64), providers: [provider, secondProvider], ...(config.downloadStore ? {downloadScope:'a'.repeat(64)}:{}), readingSources: config.readingSources || [], publicReadingSources: config.publicReadingSources, privateReader: config.privateReader, mangadexSources: config.mangadexSources }); await flush();
  if (config.beforePreferences) config.beforePreferences({ nodes, window, requests, listeners });
  pending('/manga/api/preferences').answer(config.preferences || defaultPreferences, config.preferenceStatus || 200); await flush();
  return { nodes, requests, pending, window, storage, message(event) { listeners.message?.(event); }, key(event) { listeners.keydown(event); }, changeSource(source) { nodes.source.value = source; nodes.source.dispatch('change'); listeners.hashchange(); }, navigate(hash) { window.location.hash = hash; listeners.hashchange(); } };
}
test('fresh discovery omits optional null text', async () => {
  const f = await fixture(); f.pending('/manga/api/home?source=mangaupdates').answer(home); await flush();
  assert(!f.nodes.view.textContent.includes('null')); assert(f.nodes.view.textContent.includes('Trending now'));
});
test('title alternate names render actual dt/dd nodes without stringified arrays', async () => {
  const f = await fixture('#/title/mu-1'); f.pending('/manga/api/title/mu-1').answer({ item, inLibrary: false }); await flush();
  const names = f.nodes.view.querySelector('.names'); assert.deepEqual(names.children.map(n => n.tag), ['dt', 'dd', 'dt', 'dd', 'dt', 'dd']);
  assert(names.textContent.includes('Original title')); assert(!names.textContent.includes('[object'));
});
test('late discovery cannot erase newer search status or add old genres', async () => {
  const f = await fixture(); const old = f.pending('/manga/api/home?source=mangaupdates'); f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [], hasNextPage: false }); await flush();
  old.answer(home); await flush(); assert.equal(f.nodes.status.textContent, 'No results.'); assert.equal(f.nodes.genre.options.length, 2);
});
test('library mutation deduplicates repeated clicks and cannot overwrite newer route status', async () => {
  const f = await fixture('#/title/mu-1'); f.pending('/manga/api/title/mu-1').answer({ item, inLibrary: false }); await flush();
  const button = find(f.nodes.view, node => node.tag === 'button' && node.attrs['aria-pressed'] !== undefined); button.dispatch('click'); button.dispatch('click');
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  f.pending('/manga/api/library', 'POST').answer({ inLibrary: true }); await flush(); assert.equal(f.nodes.status.textContent, 'No results.');
});
test('request submit is single-flight and stale completion does not refresh or reset form', async () => {
  const f = await fixture('#/requests?title=Example'); f.pending('/manga/api/requests').answer({ requests: [] }); await flush();
  const form = f.nodes.view.querySelector('form'); form.dispatch('submit'); form.dispatch('submit'); assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  f.pending('/manga/api/requests', 'POST').answer({ duplicate: false }); await flush(); assert.equal(f.nodes.status.textContent, 'No results.'); assert.equal(form.resetCount, undefined);
  assert.equal(f.requests.filter(r => r.url === '/manga/api/requests').length, 2);
});
test('old request route completion cannot focus title input or clear current status', async () => {
  const f = await fixture('#/requests?title=Example'); const old = f.pending('/manga/api/requests');
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush(); old.answer({ requests: [] }); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.');
});
for (const route of ['search', 'library']) test(`${route} pagination is single-flight and stale errors do not overwrite status`, async () => {
  const f = await fixture(route === 'search' ? '#/search?q=old' : '#/library');
  const url = page => route === 'search' ? searchUrl('old', page) : `/manga/api/library?page=${page}`;
  const items = route === 'search' ? [item] : [{ item, addedAt: '2026-11-09' }];
  f.pending(url(1)).answer({ page: 1, items, total: 3, hasNextPage: true }); await flush();
  assert(!f.nodes.view.textContent.includes('null'));
  const button = f.nodes.view.querySelector('button'); button.dispatch('click'); button.dispatch('click');
  assert.equal(f.requests.filter(r => r.url === url(2)).length, 1);
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  f.pending(url(2)).answer({ error: 'Old page failed' }, 500); await flush(); assert.equal(f.nodes.status.textContent, 'No results.');
});
test('owner save is single-flight and stale completion cannot refresh requests', async () => {
  const f = await fixture('#/requests', true);
  f.pending('/manga/api/requests').answer({ requests: [{ id: 'r1', title: 'Example', status: 'pending', supporters: 1, createdAt: '2026-11-09', updatedAt: '2026-11-09' }] }); await flush();
  const save = f.nodes.view.querySelector('.owner-controls').querySelector('button'); save.dispatch('click'); save.dispatch('click');
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  f.pending('/manga/api/requests/r1/status', 'POST').answer({}); await flush(); assert.equal(f.nodes.status.textContent, 'No results.');
  assert.equal(f.requests.filter(r => r.url === '/manga/api/requests').length, 1);
});

test('saved source defaults populate controls and empty browse uses the saved sort', async () => {
  const preferences = { defaultSource: 'mangaupdates', sources: { mangaupdates: { query: '', genre: 'Action', sort: 'title', kind: 'Manhwa', status: 'completed' } } };
  const f = await fixture('#/search', false, { preferences });
  assert.equal(f.nodes.genre.value, 'Action'); assert.equal(f.nodes.sort.value, 'title');
  f.pending(searchUrl('', 1, { genre: 'Action', sort: 'title', kind: 'Manhwa', status: 'completed' })).answer({ page: 1, items: [], hasNextPage: false }); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.');
});
test('explicit URL values, including empty values, override defaults and restore on back/forward', async () => {
  const preferences = { defaultSource: 'mangaupdates', sources: { mangaupdates: { query: 'saved', genre: 'Action', sort: 'title', kind: 'Manhwa', status: 'completed' } } };
  const first = '#/search?source=mangaupdates&q=&genre=&sort=auto&kind=&status=';
  const second = '#/search?source=mangaupdates&q=explicit&genre=Action&sort=title&kind=Manhwa&status=completed';
  const f = await fixture(first, false, { preferences });
  f.pending(searchUrl()).answer({ page: 1, items: [] }); await flush();
  assert.equal(f.nodes.q.value, ''); assert.equal(f.nodes.genre.value, ''); assert.equal(f.nodes.sort.value, 'auto');
  f.navigate(second); f.pending(searchUrl('explicit', 1, { genre: 'Action', sort: 'title', kind: 'Manhwa', status: 'completed' })).answer({ page: 1, items: [] }); await flush();
  assert.equal(f.nodes.q.value, 'explicit');
  f.navigate(first); f.pending(searchUrl()).answer({ page: 1, items: [] }); await flush(); assert.equal(f.nodes.q.value, '');
  f.navigate(second); assert.equal(f.nodes.q.value, 'explicit'); assert.equal(f.nodes.kind.value, 'Manhwa');
});
test('source switching applies that source defaults, drops unsupported filters, and ignores old responses', async () => {
  const f = await fixture('#/search?q=first&genre=Action&kind=Manhwa&status=completed');
  const old = f.pending(searchUrl('first', 1, { genre: 'Action', kind: 'Manhwa', status: 'completed' }));
  f.changeSource('other');
  const other = f.pending(searchUrl('second', 1, { source: 'other', genre: 'Drama', sort: 'title' }));
  assert.equal(f.nodes.kind.value, ''); assert.equal(f.nodes.kind.disabled, true); assert.equal(f.nodes.genre.value, 'Drama');
  f.changeSource('mangaupdates'); f.pending(searchUrl()).answer({ page: 1, items: [], hasNextPage: false }); await flush();
  old.answer({ page: 1, items: [item], hasNextPage: false }); other.answer({ page: 1, items: [item], hasNextPage: false }); await flush();
  assert.equal(f.nodes.source.value, 'mangaupdates'); assert.equal(f.nodes.q.value, ''); assert.equal(f.nodes.status.textContent, 'No results.'); assert(!f.nodes.view.textContent.includes('Example'));
  assert.equal(old.options.signal.aborted, true); assert.equal(other.options.signal.aborted, true);
});
test('empty form submission serializes blank overrides rather than reviving a saved query', async () => {
  const f = await fixture('#/discover', false, { preferences: { defaultSource: 'mangaupdates', sources: { mangaupdates: { query: 'saved' } } } });
  f.nodes.q.value = ''; f.nodes['search-form'].dispatch('submit');
  const params = new URLSearchParams(f.window.location.hash.split('?')[1]); assert.equal(params.get('q'), ''); assert.equal(params.has('genre'), true);
  f.navigate(f.window.location.hash); assert(f.pending(searchUrl()));
});
test('saving defaults is single-flight and failures retain controls without claiming success', async () => {
  const f = await fixture(); f.nodes.q.value = 'keep this'; f.nodes['default-source'].checked = true;
  f.nodes['save-defaults'].dispatch('click'); f.nodes['save-defaults'].dispatch('click'); f.nodes['reset-defaults'].dispatch('click');
  const save = f.pending('/manga/api/preferences', 'POST'); assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  assert.deepEqual(JSON.parse(save.options.body), { source: 'mangaupdates', defaults: { query: 'keep this', genre: '', sort: 'auto', kind: '', status: '' }, makeDefault: true });
  save.answer({ error: 'Storage unavailable' }, 503); await flush();
  assert.match(f.nodes['preferences-status'].textContent, /not saved.*Storage unavailable/); assert.equal(f.nodes.q.value, 'keep this'); assert.equal(f.nodes['save-defaults'].disabled, false);
});
test('late preference save cannot replace newer source controls or status', async () => {
  const f = await fixture(); f.nodes.q.value = 'first'; f.nodes['save-defaults'].dispatch('click');
  const save = f.pending('/manga/api/preferences', 'POST'); f.changeSource('other');
  f.pending(searchUrl('second', 1, { source: 'other', genre: 'Drama', sort: 'title' })).answer({ page: 1, items: [] }); await flush();
  save.answer({ defaultSource: 'mangaupdates', sources: { mangaupdates: { query: 'first' } } }); await flush();
  assert.equal(f.nodes.q.value, 'second'); assert.equal(f.nodes.source.value, 'other'); assert.equal(f.nodes['preferences-status'].textContent, ''); assert.equal(f.nodes.status.textContent, 'No results.');
});
test('reset stores factory defaults for only the selected source', async () => {
  const f = await fixture('#/discover', false, { preferences: { defaultSource: 'mangaupdates', sources: { mangaupdates: { query: 'saved', sort: 'title' }, other: { query: 'untouched' } } } });
  f.nodes['reset-defaults'].dispatch('click'); const reset = f.pending('/manga/api/preferences', 'POST');
  assert.deepEqual(JSON.parse(reset.options.body), { source: 'mangaupdates', defaults: provider.defaults, makeDefault: false });
  reset.answer({ defaultSource: 'mangaupdates', sources: { mangaupdates: provider.defaults, other: { query: 'untouched' } } }); await flush();
  assert.equal(f.nodes.q.value, ''); assert.equal(f.nodes.sort.value, 'auto'); assert.match(f.nodes['preferences-status'].textContent, /restored/);
  f.changeSource('other'); assert.equal(f.nodes.q.value, 'untouched');
});
test('editing controls during a pending reset does not erase the newer edit', async () => {
  const f = await fixture(); f.nodes['reset-defaults'].dispatch('click'); f.nodes.q.value = 'new edit'; f.nodes.q.dispatch('input');
  f.pending('/manga/api/preferences', 'POST').answer(defaultPreferences); await flush(); assert.equal(f.nodes.q.value, 'new edit'); assert.match(f.nodes['preferences-status'].textContent, /newer form edits/);
});
test('failed preference load is visible and catalogue remains usable', async () => {
  const f = await fixture('#/discover', false, { preferences: { error: 'Unavailable' }, preferenceStatus: 503 });
  assert.match(f.nodes['preferences-status'].textContent, /could not be loaded/);
  f.pending('/manga/api/home?source=mangaupdates').answer(home); await flush(); assert(f.nodes.view.textContent.includes('Recently added'));
});
test('unknown sources are not silently sent to a different provider', async () => {
  const f = await fixture('#/search?source=madoc&q=Example'); assert.match(f.nodes.view.textContent, /source is unavailable/);
  assert(!f.requests.some(r => r.url.startsWith('/manga/api/search')));
});
test('catalogue attribution and Tachimanga links are honest and provider text stays literal', async () => {
  const f = await fixture('#/title/mu-1'); const name = 'Title & /中文? <img src=x onerror=alert(1)>';
  f.pending('/manga/api/title/mu-1').answer({ item: { ...item, title: name }, inLibrary: false }); await flush();
  const download = byText(f.nodes.view, 'Find torrent editions');
  const params = new URLSearchParams(download.attrs.href.split('?')[1]);
  assert.equal(download.attrs.target, '_top'); assert.equal(params.get('reader'), '/title/mu-1'); assert.equal(params.get('downloads'), name);
  const link = find(f.nodes.view, n => n.tag === 'a' && n.textContent === 'Search in Tachimanga');
  assert.equal(link.attrs.href, `tachimanga://go?url=/global-search?query=${encodeURIComponent(encodeURIComponent(name))}`);
  assert.match(f.nodes.view.textContent, /View on MangaUpdates/); assert.match(f.nodes.view.textContent, /Requires the separate Tachimanga app/); assert(!f.nodes.view.textContent.includes('View on AniList'));
  assert(f.nodes.view.textContent.includes(name)); assert(!f.nodes['source-info'].textContent.includes('null'));
});
test('source shelf labels replace misleading release headings and aliases are disclosed', async () => {
  const f = await fixture(); f.pending('/manga/api/home?source=mangaupdates').answer({ ...home, shelfLabels: { trending: 'Weekly popularity', popular: 'Highest rated', newReleases: 'Recently added' } }); await flush();
  assert(f.nodes.view.textContent.includes('Weekly popularity')); assert(!f.nodes.view.textContent.includes('New this year'));
  f.navigate('#/search?q=alias'); f.pending(searchUrl('alias')).answer({ page: 1, items: [item], aliasSearch: { query: 'alias', searchTitle: 'Actual indexed title', origin: 'reviewed-arabic-alias' } }); await flush();
  assert(f.nodes.view.textContent.includes('Actual indexed title')); assert(f.nodes.view.textContent.includes('reviewed Arabic title alias'));
});

const byText = (node, text) => find(node, element => element.textContent === text);
const book = { id: 'book-1', title: 'Owned book', pageCount: 4, page: 2, completed: false };
test('unconfigured reader is honest and does not request nonexistent books', async () => {
  const f = await fixture('#/files'); f.pending('/manga/api/reader/status').answer({ available: false, source: 'komga', name: 'My authorized library', code: 'reader_setup_required' }); await flush();
  assert.match(f.nodes.view.textContent, /not connected yet/); assert.equal(f.nodes.status.textContent, 'Reader setup is required.');
  assert(!f.requests.some(r => r.url.startsWith('/manga/api/reader/series')));
});
test('MangaDex English and Arabic stay distinct in reading-source navigation', async () => {
  const f = await fixture('#/files?source=mangadex-ar', false, { mangadexSources: ['mangadex-en', 'mangadex-ar'] });
  f.pending('/manga/api/reader/status?source=mangadex-ar').answer({ available: true, name: 'MangaDex · Arabic' }); await flush();
  f.pending('/manga/api/reader/series?q=&page=1&source=mangadex-ar').answer({ items: [], page: 1, hasNextPage: false }); await flush();
  assert.equal(byText(f.nodes.view, 'MangaDex · English').attrs.href, '#/files?q=&page=1&source=mangadex-en');
  assert.equal(find(f.nodes.view, n => n.tag === 'a' && n.textContent === 'MangaDex · Arabic').attrs['aria-current'], 'page');
  assert.match(f.nodes.view.textContent, /Browse available Arabic chapters on MangaDex. Your progress is private./);
  assert.ok(find(f.nodes.view, n => n.attrs['aria-label'] === 'Search MangaDex'));
  assert.match(f.nodes.view.textContent, /No matching MangaDex titles/);
  const unavailable = await fixture('#/files?source=mangadex-ar');
  assert.match(unavailable.nodes.view.textContent, /Reading source unavailable/);
  assert.equal(unavailable.requests.some(r => r.url.includes('source=mangadex-ar')), false);
});
test('MangaDex chapter attribution is retained and download controls stay absent', async () => {
  const id = 'md-ar-11111111-1111-1111-1111-111111111111';
  const f = await fixture(`#/files/series/${id}`, false, { mangadexSources: ['mangadex-ar'] });
  f.pending(`/manga/api/reader/series/${id}/books?page=1`).answer({ items: [{ ...book, source: 'mangadex-ar', downloadable: false, attribution: 'MangaDex · Translation group Example' }], page: 1, hasNextPage: false }); await flush();
  assert.match(f.nodes.view.textContent, /MangaDex · Translation group Example/);
  assert.match(f.nodes.view.textContent, /downloads are unavailable/i);
  assert.equal(find(f.nodes.view, n => n.tag === 'button' && /Download/.test(n.textContent)), undefined);
});
test('MangaDex reader proxies pages and preserves group and usage-policy credits', async () => {
  const id = 'md-ar-11111111-1111-1111-1111-111111111111', seriesId = 'md-ar-22222222-2222-2222-2222-222222222222';
  const f = await fixture(`#/read/${id}?series=${seriesId}`, false, { mangadexSources: ['mangadex-ar'] });
  const groupUrl = 'https://mangadex.org/group/33333333-3333-3333-3333-333333333333';
  f.pending(`/manga/api/reader/books/${id}`).answer({ ...book, id, seriesId, source: 'mangadex-ar', downloadable: false,
    attribution: 'MangaDex · Example group', policyUrl: 'https://api.mangadex.org/docs/', groups: [{ name: 'Example group', url: groupUrl }] }); await flush();
  assert.equal(f.nodes.view.querySelector('img').src, `/manga/api/reader/books/${id}/pages/2?account=${'a'.repeat(64)}`);
  assert.equal(byText(f.nodes.view, 'Example group').attrs.href, groupUrl);
  assert.equal(find(f.nodes.view, n => n.tag === 'a' && n.textContent === 'MangaDex reading conditions').attrs.href, 'https://api.mangadex.org/docs/');
  assert.match(f.nodes.view.textContent, /Credits & reading conditions/);
  assert.equal(find(f.nodes.view, n => n.tag === 'button' && /Download/.test(n.textContent)), undefined);
});
test('only owners get MangaDex removal controls and repeated saves stay single flight', async () => {
  const config = { mangadexSources: ['mangadex-en', 'mangadex-ar'] };
  const viewer = await fixture('#/sources', false, config);
  assert.equal(viewer.requests.some(r => r.url.includes('/mangadex/removals')), false);
  const f = await fixture('#/sources', true, config);
  const path = '/manga/api/sources/mangadex/removals';
  f.pending(path).answer({ entries: [] }); await flush();
  const form = find(f.nodes.view, n => n.tag === 'form' && find(n, child => child.attrs['aria-label'] === 'MangaDex identifier'));
  find(form, n => n.attrs['aria-label'] === 'Content to remove').value = 'group';
  find(form, n => n.attrs['aria-label'] === 'Removal language').value = 'ar';
  find(form, n => n.attrs['aria-label'] === 'MangaDex identifier').value = '11111111-1111-1111-1111-111111111111';
  form.dispatch('submit'); form.dispatch('submit');
  assert.equal(f.requests.filter(r => r.url === path && r.options.method === 'POST').length, 1);
  const request = f.pending(path, 'POST'), entry = { kind: 'group', id: '11111111-1111-1111-1111-111111111111', language: 'ar' };
  assert.deepEqual(JSON.parse(request.options.body), entry);
  request.answer({ entries: [entry] }); await flush();
  f.pending(path).answer({ entries: [entry] }); await flush();
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Restore listing').dispatch('click');
  assert(f.pending(`${path}/group/${entry.id}?language=ar`, 'DELETE'));
});
test('files search and both catalogue paginations remain inside the authorized reader', async () => {
  const f = await fixture('#/files?q=one&page=2'); f.pending('/manga/api/reader/status').answer({ available: true, name: 'My authorized library' }); await flush();
  f.pending('/manga/api/reader/series?q=one&page=2').answer({ items: [{ id: 'series-1', title: '<b>Plain title</b>', description: '<script>literal only</script>' }], page: 2, hasNextPage: true }); await flush();
  assert.equal(byText(f.nodes.view, 'Previous results').attrs.href, '#/files?q=one&page=1'); assert.equal(byText(f.nodes.view, 'Next results').attrs.href, '#/files?q=one&page=3');
  assert(f.nodes.view.textContent.includes('<script>literal only</script>'));
  const input = f.nodes.view.querySelector('input'); input.value = 'new query'; f.nodes.view.querySelector('form').dispatch('submit'); assert.equal(f.window.location.hash, '#/files?q=new+query&page=1');
  f.navigate('#/files/series/series-1?page=2'); f.pending('/manga/api/reader/series/series-1/books?page=2').answer({ items: [book], page: 2, hasNextPage: true }); await flush();
  assert.equal(byText(f.nodes.view, 'Continue reading').attrs.href, '#/read/book-1?series=series-1'); assert.equal(byText(f.nodes.view, 'Previous results').attrs.href, '#/files/series/series-1?page=1'); assert.equal(byText(f.nodes.view, 'Next results').attrs.href, '#/files/series/series-1?page=3');
});
test('late reader setup probe and late books response cannot replace a newer route', async () => {
  const f = await fixture('#/files'); const status = f.pending('/manga/api/reader/status');
  f.navigate('#/files/series/series-1'); const books = f.pending('/manga/api/reader/series/series-1/books?page=1');
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  status.answer({ available: true }); books.answer({ items: [book], page: 1, hasNextPage: false }); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.'); assert(!f.nodes.view.textContent.includes('Owned book')); assert(!f.requests.some(r => r.url.startsWith('/manga/api/reader/series?')));
});
test('partial chapter page keeps healthy reading, pagination and an explicit retry', async () => {
  const f = await fixture('#/files/series/series-1');
  f.pending('/manga/api/reader/series/series-1/books?page=1').answer({ items: [book], page: 1, hasNextPage: true, incomplete: true }); await flush();
  assert(byText(f.nodes.view, 'Continue reading'));
  assert.equal(byText(f.nodes.view, 'Next results').attrs.href, '#/files/series/series-1?page=2');
  assert.match(f.nodes.view.textContent, /Some chapters are temporarily unavailable/);
  byText(f.nodes.view, 'Retry unavailable chapters').dispatch('click');
  assert.equal(f.requests.filter(r => r.url === '/manga/api/reader/series/series-1/books?page=1').length, 2);
});
test('reader resumes server progress, uses only protected page URLs, and saves after image load', async () => {
  const f = await fixture('#/read/book-1?series=series-1'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  const image = f.nodes.view.querySelector('img'); assert.equal(image.src, '/manga/api/reader/books/book-1/pages/2?account=' + 'a'.repeat(64)); assert.match(f.nodes.status.textContent, /Page 2 of 4/);
  assert.equal(f.nodes.source.value, 'mangaupdates'); assert.equal(f.nodes.q.value, '');
  assert.equal(byText(f.nodes.view, 'Close reader').attrs.href, '#/files/series/series-1?page=1'); assert(!f.requests.some(r => r.options.method === 'POST'));
  image.dispatch('load'); image.dispatch('load'); const progress = f.pending('/manga/api/reader/books/book-1/progress', 'POST');
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1); assert.deepEqual(JSON.parse(progress.options.body), { page: 2, completed: false, position:{offset:0,mode:'paged',direction:'ltr',fit:'width'} });
  progress.answer(book); await flush(); assert(f.nodes.view.textContent.includes('Reading progress saved.'));
  const next = byText(f.nodes.view, 'Next page'); next.dispatch('click'); next.dispatch('click'); assert.equal(f.window.location.hash, '#/read/book-1?page=3&series=series-1');
});
test('reader serializes page progress so late saves cannot roll the book back', async () => {
  const f = await fixture('#/read/book-1?page=1'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); f.nodes.view.querySelector('img').dispatch('load');
  const first = f.pending('/manga/api/reader/books/book-1/progress', 'POST');
  f.navigate('#/read/book-1?page=2'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); f.nodes.view.querySelector('img').dispatch('load');
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  first.answer({ ...book, page: 1 }); await flush();
  const second = f.pending('/manga/api/reader/books/book-1/progress', 'POST'); assert.deepEqual(JSON.parse(second.options.body), { page: 2, completed: false, position:{offset:0,mode:'paged',direction:'ltr',fit:'width'} });
  assert(!f.nodes.view.textContent.includes('Reading progress saved.')); second.answer(book); await flush(); assert(f.nodes.view.textContent.includes('Reading progress saved.'));
});
test('reader load error does not save unseen page and progress failure supports single-flight retry', async () => {
  const f = await fixture('#/read/book-1?page=4'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  const image = f.nodes.view.querySelector('img'); image.dispatch('error'); assert.match(f.nodes.view.textContent, /could not be loaded/); assert(!f.requests.some(r => r.options.method === 'POST'));
  image.dispatch('load'); const progress = f.pending('/manga/api/reader/books/book-1/progress', 'POST'); assert.deepEqual(JSON.parse(progress.options.body), { page: 4, completed: false, position:{offset:0,mode:'paged',direction:'ltr',fit:'width'} });
  progress.answer({ error: 'Storage unavailable' }, 503); await flush(); const retry = byText(f.nodes.view, 'Retry saving progress'); assert.equal(retry.hidden, false); assert.match(f.nodes.view.textContent, /not saved/);
  retry.dispatch('click'); retry.dispatch('click'); assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 2);
  f.pending('/manga/api/reader/books/book-1/progress', 'POST').answer({ ...book, page: 4, completed: true }); await flush(); assert.equal(retry.hidden, true); assert.match(f.nodes.view.textContent, /End of book/);
});
test('close and back/forward prevent old page events and saves from changing the current view', async () => {
  const first = '#/read/book-1?page=1'; const second = '#/read/book-1?page=2';
  const f = await fixture(first); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); const image = f.nodes.view.querySelector('img'); image.dispatch('load'); const save = f.pending('/manga/api/reader/books/book-1/progress', 'POST');
  f.navigate(second); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); assert.equal(f.nodes.view.querySelector('img').src, '/manga/api/reader/books/book-1/pages/2?account=' + 'a'.repeat(64));
  f.navigate(first); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); assert.equal(f.nodes.view.querySelector('img').src, '/manga/api/reader/books/book-1/pages/1?account=' + 'a'.repeat(64));
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  save.answer({ error: 'Old failure' }, 503); image.dispatch('error'); image.dispatch('load'); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.'); assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1); assert(!f.nodes.view.textContent.includes('Old failure'));
});
test('reader rejects out-of-range explicit pages without fetching images or saving progress', async () => {
  const f = await fixture('#/read/book-1?page=99'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); assert.match(f.nodes.view.textContent, /outside this book/); assert(!f.nodes.view.querySelector('img'));
  f.navigate('#/read/book-1?page=2'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); const input = f.nodes.view.querySelector('input'); input.value = '0'; f.nodes.view.querySelector('form').dispatch('submit'); assert.equal(f.window.location.hash, '#/read/book-1?page=2'); assert.match(f.nodes.status.textContent, /Choose a page from 1 to 4/);
});

test('saved starting source and hash changes during initialization are respected', async () => {
  const f = await fixture('#/discover', false, { preferences: { defaultSource: 'other', sources: {} }, beforePreferences({ window, listeners, requests }) { window.location.hash = '#/search?q=latest'; listeners.hashchange(); assert(!requests.some(r => r.url.includes('/search?'))); } });
  f.pending(searchUrl('latest', 1, { source: 'other', genre: 'Drama', sort: 'title' })).answer({ page: 1, items: [] }); await flush();
  assert.equal(f.nodes.source.value, 'other'); assert.equal(f.nodes.q.value, 'latest'); assert(!f.requests.some(r => r.url.includes('/home')));
});
test('completed chapters keep their saved page; Start over is an explicit action', async () => {
  const f = await fixture('#/read/book-1'); f.pending('/manga/api/reader/books/book-1').answer({ ...book, page:4, completed:true }); await flush();
  assert.equal(f.nodes.view.querySelector('img').src, '/manga/api/reader/books/book-1/pages/4?account='+'a'.repeat(64));
  assert.equal(byText(f.nodes.view,'Next page').disabled,true);
  f.navigate('#/read/book-1?page=1&start=1'); f.pending('/manga/api/reader/books/book-1').answer({...book,page:4,completed:true}); await flush();
  assert.equal(f.nodes.view.querySelector('img').src, '/manga/api/reader/books/book-1/pages/1?account='+'a'.repeat(64));
  assert.equal(byText(f.nodes.view,'Previous page').disabled,true);
});

test('reviewed Arabic alias is disclosed even when the provider has no result', async () => {
  const f = await fixture('#/search?q=%D8%A8%D9%8A%D8%B1%D8%B3%D9%8A%D8%B1%D9%83');
  f.pending(searchUrl('بيرسيرك')).answer({ page: 1, items: [], aliasSearch: { query: 'بيرسيرك', searchTitle: 'Berserk', origin: 'reviewed-arabic-alias' } }); await flush();
  assert(f.nodes.view.textContent.includes('Berserk')); assert(f.nodes.view.textContent.includes('reviewed Arabic title alias')); assert.equal(f.nodes.status.textContent, 'No results.');
});

test('recommended sort follows provider defaults and replaces obsolete saved or explicit sorts', async () => {
  const f = await fixture('#/search?q=keyword', false, { preferences: { defaultSource: 'mangaupdates', sources: { mangaupdates: { sort: 'rank' } } } });
  f.pending(searchUrl('keyword')).answer({ page: 1, items: [], effectiveSort: 'score' }); await flush();
  assert.equal(f.nodes.sort.value, 'auto'); assert(f.nodes.sort.options.some(option => option.value === 'auto' && option.textContent === 'Recommended')); assert(!f.nodes.sort.options.some(option => option.value === 'rank'));
  f.navigate('#/search?q=&sort=rank'); f.pending(searchUrl()).answer({ page: 1, items: [], effectiveSort: 'week_pos' }); await flush();
  assert.equal(f.nodes.sort.value, 'auto');
  f.nodes['save-defaults'].dispatch('click'); const save = f.pending('/manga/api/preferences', 'POST'); assert.equal(JSON.parse(save.options.body).defaults.sort, 'auto');
  save.answer({ defaultSource: 'mangaupdates', sources: { mangaupdates: provider.defaults } }); await flush();
});

test('chapter navigation remains in-app and ignores a late neighbor response after leaving reader', async () => {
  const f = await fixture('#/read/book-1?series=series-1'); f.pending('/manga/api/reader/books/book-1').answer({ ...book, seriesId: 'series-1' }); await flush();
  assert.equal(find(f.nodes.view, node => node.tag === 'a' && node.textContent === 'Chapters & books').attrs.href, '#/files/series/series-1?page=1');
  f.pending('/manga/api/reader/books/book-1/neighbors').answer({ previous: null, next: { id: 'book-2', title: 'Second chapter', seriesId: 'series-1' } }); await flush();
  assert.match(byText(f.nodes.view, 'Next chapter / book').attrs.href, /^#\/read\/book-2/);
  assert(!f.nodes.view.textContent.includes('Second chapter'));
  const reveal = byText(f.nodes.view, 'Reveal next chapter title'); reveal.dispatch('click', { currentTarget: reveal });
  assert.match(byText(f.nodes.view, 'Next chapter / book: Second chapter').attrs.href, /^#\/read\/book-2/);
  f.navigate('#/read/book-2?series=series-1'); f.pending('/manga/api/reader/books/book-2').answer({ ...book, id: 'book-2', seriesId: 'series-1' }); await flush();
  const late = f.pending('/manga/api/reader/books/book-2/neighbors'); f.navigate('#/search?q=new');
  f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush(); late.answer({ next: {id:'book-3',title:'Stale',seriesId:'series-1'} }); await flush(); assert(!f.nodes.view.textContent.includes('Stale'));
});
test('reader provides fit-width and fit-page modes without changing saved page', async () => {
  const f = await fixture('#/read/book-1'); f.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  const fit = find(f.nodes.view, node => node.attrs['aria-label'] === 'Page size'); const image = f.nodes.view.querySelector('img');
  assert.equal(image.attrs['data-fit'], 'width'); fit.value = 'page'; fit.dispatch('change'); assert.equal(image.attrs['data-fit'], 'page');
  assert(!f.requests.some(r=>r.options.method==='POST'));
});

test('reader keyboard respects direction, focused controls, and newer routes', async()=>{
 const f=await fixture('#/read/book-1?page=2');f.pending('/manga/api/reader/books/book-1').answer({...book,seriesId:'series-1',direction:'ltr'});await flush();
 let prevented=0; const event=(key,target={tagName:'BODY'})=>({key,target,preventDefault(){prevented++}});
 f.key(event('ArrowRight',{tagName:'INPUT'}));assert.equal(prevented,0);
 f.key(event('ArrowRight'));assert.match(f.window.location.hash,/page=3/);assert.equal(prevented,1);
 f.navigate('#/search?q=new');f.pending(searchUrl('new')).answer({items:[],page:1});await flush();f.key(event('ArrowLeft'));assert.equal(f.window.location.hash,'#/search?q=new');
});
test('authorized downloads use same-origin chapter routes and show the source license',async()=>{
 const f=await fixture('#/read/book-1');f.pending('/manga/api/reader/books/book-1').answer({...book,downloadable:true,attribution:'Art by Author',license:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',sourceUrl:'https://www.peppercarrot.com/'});await flush();
 const button=find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Download this chapter');assert(button);assert.match(f.nodes.view.textContent,/Art by Author/);assert.match(f.nodes.view.textContent,/CC BY 4.0/);
});

 test('each reader page resets focus and scroll to its beginning without waiting for image bytes', async () => {
  const f=await fixture('#/read/book-1?page=1');f.pending('/manga/api/reader/books/book-1').answer(book);await flush();
  assert.equal(f.nodes.view.focused,true);assert.equal(f.nodes.view.focusOptions.preventScroll,true);assert.equal(f.nodes.view.scrollOptions.block,'start');assert.equal(f.nodes.view.scrollCount,1);
  f.navigate('#/read/book-1?page=2');f.pending('/manga/api/reader/books/book-1').answer(book);await flush();assert.equal(f.nodes.view.scrollCount,2);
 });

test('downloads save original bytes to this browser before claiming ready; server route stays authenticated',async()=>{
 let saved,finish;const store={save:entry=>{saved=entry;return new Promise(r=>finish=r)}};
 const f=await fixture('#/read/book-1',false,{downloadStore:store});f.pending('/manga/api/reader/books/book-1').answer({...book,downloadable:true});await flush();
 const button=find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Download this chapter');button.dispatch('click');button.dispatch('click');await flush();
 const request=f.pending('/manga/api/reader/books/book-1/download');assert.equal(request.options.credentials,'same-origin');assert.equal(request.options.redirect,'error');request.answerFile(new Uint8Array([80,75,3,4]));await flush();await flush();
 assert(saved.blob instanceof Blob);assert.equal(saved.bookId,'book-1');assert.equal(f.window.location.hash,'#/read/book-1');finish();await flush();assert.equal(f.window.location.hash,'#/downloads');
});
test('Downloads exports stored bytes as CBZ or ZIP without claiming confirmed filesystem save',async()=>{
 const row={bookId:'book-1',title:'Downloaded comic',filename:'book-1.cbz',byteSize:4,savedAt:1};const store={list:async()=>[row],get:async()=>({...row,blob:new Blob(['test'])})};
 const f=await fixture('#/downloads',false,{downloadStore:store});await flush();await flush();
 const cbz=find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Save CBZ to device');const zip=find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Save ZIP to Files');assert(cbz);assert(zip);assert(!find(f.nodes.view,n=>n.attrs.href?.startsWith('blob:')));zip.dispatch('click');await flush();await flush();const link=find(f.nodes.view,n=>n.tag==='a'&&n.attrs.download==='book-1.zip');assert.match(link.attrs.href,/^blob:/);assert.equal(link.clicked,true);assert.match(f.nodes.view.textContent,/not a confirmed system file/);assert.match(f.nodes.view.textContent,/Offline reading in Sahilo is not available yet/);
 f.navigate('#/files');
});
test('official source entry is explicitly external and never an iframe',async()=>{
 const f=await fixture('#/sources',false,{readingSources:[{name:'MANGA Plus',url:'https://mangaplus.shueisha.co.jp/updates',description:'Opens on MANGA Plus'}]});
 const link=find(f.nodes.view,n=>n.tag==='a'&&n.textContent==='Open site ↗');assert.equal(link.attrs.target,'_blank');assert.equal(link.attrs.rel,'noopener noreferrer');assert(!find(f.nodes.view,n=>n.tag==='iframe'));
});
test('embedded stored archive export delegates to the current parent without clicking a child-frame blob link',async()=>{
 const sent=[];const row={bookId:'book-1',title:'Downloaded comic',filename:'Chapter 1.cbz',byteSize:4,savedAt:1};
 const store={list:async()=>[row],get:async()=>({...row,blob:new Blob(['test'])})};
 const f=await fixture('#/downloads',false,{downloadStore:store,embed:{initialized(){return true;},download(...args){sent.push(args);return true;}}});
 await flush();await flush();find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Save ZIP to Files').dispatch('click');await flush();await flush();
 assert.equal(sent.length,1);assert.match(sent[0][0],/^blob:/);assert.equal(sent[0][1],'Chapter 1.zip');assert.match(sent[0][2],/^[a-f0-9]{64}$/);
 assert(!find(f.nodes.view,n=>n.tag==='a'&&n.attrs.href?.startsWith('blob:')));
});
test('source card offers in-app chapters only after account reader availability is confirmed',async()=>{
 const f=await fixture('#/sources');
 assert(!find(f.nodes.view,n=>n.tag==='a'&&n.attrs.href==='#/files'));
 assert(find(f.nodes.view,n=>n.tag==='li'&&n.attrs['aria-live']==='polite'&&n.attrs['aria-atomic']==='true'));
 f.pending('/manga/api/reader/status').answer({available:true,name:'Shared comics'});await flush();
 assert.match(f.nodes.view.textContent,/In-app/);assert.match(f.nodes.view.textContent,/Shared comics/);
 assert(find(f.nodes.view,n=>n.tag==='a'&&n.textContent==='Read'&&n.attrs.href==='#/files'));
 assert(!f.nodes.view.textContent.includes('starter'));
});
test('disconnected or failed reader is never labelled available and can be retried',async()=>{
 const f=await fixture('#/sources');
 f.pending('/manga/api/reader/status').answer({available:false});await flush();
 assert.match(f.nodes.view.textContent,/Not connected/);assert(!find(f.nodes.view,n=>n.attrs.href==='#/files'));
 f.navigate('#/sources');f.pending('/manga/api/reader/status').answer({error:'Unavailable'},503);await flush();
 assert.match(f.nodes.view.textContent,/Unavailable/);
 find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Try again').click();
 f.pending('/manga/api/reader/status').answer({available:true,name:'Reconnected'});await flush();
 assert.match(f.nodes.view.textContent,/Reconnected/);
});
test('source availability arriving after navigation cannot repaint the current route',async()=>{
 const f=await fixture('#/sources');const stale=f.pending('/manga/api/reader/status');
 f.navigate('#/library');const current=f.nodes.view.textContent;
 stale.answer({available:true,name:'Stale reader'});await flush();
 assert.equal(f.nodes.view.textContent,current);assert(!f.nodes.view.textContent.includes('Stale reader'));
});
test('vertical mode uses authorized reader module, no paged-image prefetch or hidden progress save',async()=>{
 let args,cleaned=false;const webtoon={create:options=>{args=options;return{element:new Element('section'),cleanup:()=>{cleaned=true}}}};
 const f=await fixture('#/read/book-1',false,{webtoon});f.pending('/manga/api/reader/books/book-1').answer(book);await flush();
 const mode=find(f.nodes.view,n=>n.attrs['aria-label']==='Reader layout');mode.value='webtoon';mode.dispatch('change');f.pending('/manga/api/reader/books/book-1').answer(book);await flush();assert.equal(args.bookId,'book-1');assert(!f.nodes.view.querySelector('img'));assert(!f.requests.some(r=>r.options.method==='POST'));
 args.onProgress(2);assert.equal(JSON.parse(f.pending('/manga/api/reader/books/book-1/progress','POST').options.body).page,2);f.navigate('#/files');assert.equal(cleaned,true);
});

test('provider cover displays only allowlisted supplied image and failure never shows a broken image',async()=>{
 const f=await fixture('#/title/mu-1');f.pending('/manga/api/title/mu-1').answer({item:{...item,cover:'https://cdn.mangaupdates.com/image/i531056.jpg'},inLibrary:false});await flush();
 const img=f.nodes.view.querySelector('img');assert.equal(img.src,'https://cdn.mangaupdates.com/image/i531056.jpg');img.dispatch('error');assert(!f.nodes.view.querySelector('img'));assert.match(f.nodes.view.textContent,/Cover unavailable/);
});
test('downloaded device files appear in Library without mutating saved metadata titles',async()=>{
 const store={list:async()=>[{bookId:'b',title:'Local chapter',filename:'b.cbz',byteSize:5,savedAt:1}]};const f=await fixture('#/library',false,{downloadStore:store});f.pending('/manga/api/library?page=1').answer({items:[],total:0,page:1,hasNextPage:false});await flush();assert.match(f.nodes.view.textContent,/Local chapter/);assert.match(f.nodes.view.textContent,/saved in this browser/);assert(!f.requests.some(r=>r.options.method==='POST'));
});

test('account switching blocks an old tab from reading or exporting prior account downloads',async()=>{
 let reads=0;const row={bookId:'book-1',title:'Private saved title',filename:'book-1.cbz',byteSize:4,savedAt:1};const config={downloadStore:{list:async()=>[row],get:async()=>{reads++;return{...row,blob:new Blob(['test'])}}}};
 const f=await fixture('#/downloads',false,config);await flush();const exportButton=find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Save ZIP to Files');assert(exportButton);config.currentDownloadScope='b'.repeat(64);exportButton.dispatch('click');await flush();await flush();assert.equal(reads,0);assert.match(f.nodes.status.textContent,/account changed/);assert(!find(f.nodes.view,n=>n.attrs.href?.startsWith('blob:')));
});
test('account switching during fetch cannot save current account bytes in prior account storage',async()=>{
 let saves=0;const config={downloadStore:{save:async()=>{saves++}}};const f=await fixture('#/read/book-1',false,config);f.pending('/manga/api/reader/books/book-1').answer({...book,downloadable:true});await flush();find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Download this chapter').dispatch('click');await flush();const req=f.pending('/manga/api/reader/books/book-1/download');config.currentDownloadScope='b'.repeat(64);req.answerFile(new Uint8Array([80,75,3,4]));await flush();await flush();assert.equal(saves,0);assert.match(f.nodes.status.textContent,/account changed/);
});
test('vertical progress failure can retry, and switching layouts keeps the actual visible page',async()=>{
 let args;const webtoon={create:o=>{args=o;return{element:new Element('section'),cleanup(){}}}};const f=await fixture('#/read/book-1?page=1',false,{webtoon});f.pending('/manga/api/reader/books/book-1').answer(book);await flush();let mode=find(f.nodes.view,n=>n.attrs['aria-label']==='Reader layout');mode.value='webtoon';mode.dispatch('change');f.pending('/manga/api/reader/books/book-1').answer(book);await flush();args.onProgress(3);f.pending('/manga/api/reader/books/book-1/progress','POST').answer({error:'Storage failed'},503);await flush();const retry=find(f.nodes.view,n=>n.tag==='button'&&n.textContent==='Retry saving progress');assert.equal(retry.hidden,false);retry.dispatch('click');assert.equal(JSON.parse(f.pending('/manga/api/reader/books/book-1/progress','POST').options.body).page,3);f.pending('/manga/api/reader/books/book-1/progress','POST').answer({});await flush();assert.equal(retry.hidden,true);assert.match(f.nodes.view.textContent,/Page 3 of 4/);mode=find(f.nodes.view,n=>n.attrs['aria-label']==='Reader layout');mode.value='paged';mode.dispatch('change');const layoutSave=f.pending('/manga/api/reader/books/book-1/progress','POST');assert.equal(JSON.parse(layoutSave.options.body).position.mode,'paged');layoutSave.answer({});await flush();f.pending('/manga/api/reader/books/book-1').answer({...book,page:3,position:{mode:'paged',offset:0,direction:'ltr',fit:'width'}});await flush();assert.equal(f.nodes.view.querySelector('img').src,'/manga/api/reader/books/book-1/pages/3?account=' + 'a'.repeat(64));
});

test('embedded CBZ download binds the account and reports expiry or mismatch to the parent without saving', async () => {
  for (const [status, expected] of [[401, 'auth-required'], [409, 'account-changed']]) {
    const commands = []; let saved = false;
    const embed = { initialized: () => true, replace() {}, navigate() {}, command: value => commands.push(value) };
    const f = await fixture('#/read/book-1?page=1', false, { embed, downloadStore: { save: async () => { saved = true; } } });
    f.pending('/manga/api/reader/books/book-1').answer({ ...book, downloadable: true }); await flush();
    find(f.nodes.view, node => node.tag === 'button' && node.textContent === 'Download this chapter').dispatch('click'); await flush();
    const download = f.pending('/manga/api/reader/books/book-1/download');
    assert.equal(download.options.headers['X-Streamio-Account'], 'a'.repeat(64));
    download.answer({}, status); await flush();
    assert.deepEqual(commands, [expected]); assert.equal(saved, false); assert.equal(f.nodes.view.children.length, 0);
  }
});


test('readable series has a direct embedded Read action and a separate chapter list', async () => {
  const f=await fixture('#/files');f.pending('/manga/api/reader/status').answer({available:true});await flush();
  f.pending('/manga/api/reader/series?q=&page=1').answer({items:[{id:'series-1',title:'First',hasResume:false},{id:'series-2',title:'Second',hasResume:true}],page:1,hasNextPage:false});await flush();
  assert.equal(byText(f.nodes.view,'Read').attrs.href,'#/resume/series-1');
  assert.equal(byText(f.nodes.view,'Continue reading').attrs.href,'#/resume/series-2');
  assert.equal(byText(f.nodes.view,'Chapters').attrs.href,'#/files/series/series-1?page=1');
});
test('Read resolver opens only the authorized same-series chapter inside the shell', async () => {
  const sent=[];const f=await fixture('#/resume/series-1',false,{embed:{navigate:route=>sent.push(route),initialized(){return true;}}});
  f.pending('/manga/api/reader/series/series-1/resume').answer({book:{...book,id:'book-9',seriesId:'series-1'}});await flush();
  assert.deepEqual(sent,['/read/book-9?series=series-1']);
  f.navigate('#/resume/series-2');await flush();f.pending('/manga/api/reader/series/series-2/resume').answer({book:{...book,id:'other',seriesId:'wrong-series'}});await flush();
  assert.equal(sent.length,1);assert.match(f.nodes.view.textContent,/could not open a chapter automatically/);
  assert.equal(byText(f.nodes.view, 'View chapters').attrs.href, '#/files/series/series-2?page=1');
});
test('late Read resolver cannot navigate after the viewer leaves its route', async () => {
  const f=await fixture('#/resume/series-1');const request=f.pending('/manga/api/reader/series/series-1/resume');
  f.navigate('#/search?q=new');f.pending(searchUrl('new')).answer({items:[],page:1});await flush();
  request.answer({book:{...book,seriesId:'series-1'}});await flush();assert.equal(f.window.location.hash,'#/search?q=new');
});
test('Manga landing offers a Read button and account resume entries with chapter and page', async () => {
  const f=await fixture();f.pending('/manga/api/home?source=mangaupdates').answer(home);await flush();
  f.pending('/manga/api/reader/continue').answer({items:[{...book,title:'Chapter nine',seriesId:'series-1',page:3}]});await flush();
  assert.equal(byText(f.nodes.view,'Read').attrs.href,'#/files');assert.match(f.nodes.view.textContent,/Chapter ninePage 3 of 4/);
  assert.match(byText(f.nodes.view,'Continue reading').tag,/h3/);
  assert.equal(find(f.nodes.view,n=>n.tag==='a'&&n.textContent==='Continue reading').attrs.href,'#/read/book-1?series=series-1');
});
test('exact saved offset restores after attach and is not overwritten by the image load event', async () => {
  let args,started=0,cleaned=0;
  const position={track:options=>{args=options;return{start(){started++;},cleanup(){cleaned++;args.onPosition(0.72);}}}};
  const f=await fixture('#/read/book-1',false,{position});f.pending('/manga/api/reader/books/book-1').answer({...book,position:{offset:0.61,mode:'paged',direction:'rtl',fit:'width'}});await flush();
  assert.equal(started,1);assert.equal(args.startOffset,0.61);
  f.nodes.view.querySelector('img').dispatch('load');assert(!f.requests.some(r=>r.options.method==='POST'));
  args.onPosition(0.61);let save=f.pending('/manga/api/reader/books/book-1/progress','POST');
  assert.deepEqual(JSON.parse(save.options.body),{page:2,completed:false,position:{offset:0.61,mode:'paged',direction:'rtl',fit:'width'}});assert.equal(save.options.keepalive,true);
  save.answer({});await flush();f.navigate('#/files');assert.equal(cleaned,1);
  save=f.pending('/manga/api/reader/books/book-1/progress','POST');assert.equal(JSON.parse(save.options.body).position.offset,0.72);
});
test('resume URL reload restores newest webtoon page rather than stale starting page', async () => {
  let args,started=0;const webtoon={create:options=>{args=options;return{element:new Element('section'),start(){started++;},cleanup(){}}}};
  const f=await fixture('#/read/book-1?page=1&restore=1',false,{webtoon});f.pending('/manga/api/reader/books/book-1').answer({...book,page:3,position:{offset:0.58,mode:'webtoon',direction:'ltr',fit:'width'}});await flush();
  assert.equal(args.startPage,3);assert.equal(args.startOffset,0.58);assert.equal(started,1);assert(!f.nodes.view.querySelector('img'));
  args.onProgress(3,0.63);assert.equal(JSON.parse(f.pending('/manga/api/reader/books/book-1/progress','POST').options.body).position.offset,0.63);
});
test('stale Arabic interface query keeps English Read and Continue actions as same-origin reader links',async()=>{
  const f=await fixture('#/files',false,{lang:'ar'});f.pending('/manga/api/reader/status').answer({available:true});await flush();
  f.pending('/manga/api/reader/series?q=&page=1').answer({items:[{id:'one',title:'First'},{id:'two',title:'Second',hasResume:true}],page:1});await flush();
  assert.equal(byText(f.nodes.view,'Read').attrs.href,'#/resume/one');assert.equal(byText(f.nodes.view,'Continue reading').attrs.href,'#/resume/two');
});

test('Read and saved positions stay usable when the discovery catalogue fails',async()=>{
  const f=await fixture();assert.equal(byText(f.nodes.view,'Read').attrs.href,'#/files');
  f.pending('/manga/api/reader/continue').answer({items:[{...book,seriesId:'series-1'}]});await flush();
  f.pending('/manga/api/home?source=mangaupdates').answer({error:'Catalogue unavailable'},503);await flush();
  assert.equal(byText(f.nodes.view,'Read').attrs.href,'#/files');assert(find(f.nodes.view,n=>n.tag==='a'&&n.textContent==='Continue reading'));assert.match(f.nodes.view.textContent,/Retry catalogue/);
});

const titleSeriesQuery = '/manga/api/reader/series?q=Example&page=1';
async function titleFixture(config = {}) {
  const f = await fixture('#/title/mu-1', false, config);
  f.pending('/manga/api/title/mu-1').answer({ item, inLibrary: false }); await flush();
  return f;
}
async function titleLibrary(f, result) {
  f.pending('/manga/api/reader/status').answer({ available: true }); await flush();
  for (const q of [item.title, item.titles.english, item.titles.romaji, item.titles.native]) {
    const url = `/manga/api/reader/series?${new URLSearchParams({ q, page: '1' })}`;
    const request = f.requests.find(r => !r.settled && r.url === url);
    if (!request) break;
    request.answer(result); await flush();
  }
}
const publicTitleSeries = 'taddy-sss-11111111-1111-4111-8111-111111111111';
const privateTitleSeries = 'priv-example-library-series';
const connectedQuery = source => `${titleSeriesQuery}&source=${source}`;
async function titleConnectedLibrary(f, source, result) {
  f.pending(`/manga/api/reader/status?source=${source}`).answer({ available: true }); await flush();
  for (const q of [item.title, item.titles.english, item.titles.romaji, item.titles.native]) {
    const url = `/manga/api/reader/series?${new URLSearchParams({ q, page: '1', source })}`;
    const request = f.requests.find(r => !r.settled && r.url === url);
    if (!request) break;
    request.answer(result); await flush();
  }
}
for (const target of ['english', 'romaji', 'native']) test(`catalogue Read searches declared ${target} title before reporting missing chapters`, async () => {
  const f = await titleFixture({ publicReadingSources: true });
  f.pending('/manga/api/reader/status').answer({ available: false });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ available: true }); await flush();
  f.pending(connectedQuery('taddy-sss')).answer({ items: [] }); await flush();
  for (const name of ['english', 'romaji', 'native']) {
    const url = `/manga/api/reader/series?${new URLSearchParams({ q: item.titles[name], page: '1', source: 'taddy-sss' })}`;
    f.pending(url).answer({ items: name === target ? [{ id: publicTitleSeries, title: item.titles[name] }] : [] }); await flush();
    if (name === target) break;
  }
  f.pending(`/manga/api/reader/series/${publicTitleSeries}/resume`).answer({ book: {
    ...book, id: `${publicTitleSeries}-chapter`, seriesId: publicTitleSeries, started: true, page: 2 } }); await flush();
  assert.equal(byText(f.nodes.view, 'Continue reading').attrs.href, `#/resume/${publicTitleSeries}`);
  assert.match(f.nodes.view.textContent, /Page 2 of 4/);
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
  assert.equal(f.requests.filter(r => r.url.startsWith('/manga/api/reader/series?')).length,
    ['english', 'romaji', 'native'].indexOf(target) + 2);
});
test('title alias lookup preserves incomplete search uncertainty before choosing a matching edition', async () => {
  const f = await titleFixture({ publicReadingSources: true });
  f.pending('/manga/api/reader/status').answer({ available: false });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ available: true }); await flush();
  f.pending(connectedQuery('taddy-sss')).answer({ items: [], incomplete: true }); await flush();
  f.pending('/manga/api/reader/series?q=English+name&page=1&source=taddy-sss').answer({
    items: [{ id: publicTitleSeries, title: item.titles.english }] }); await flush();
  assert(byText(f.nodes.view, 'Choose reading edition'));
  assert.match(f.nodes.view.textContent, /could not be checked completely/);
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
});
test('normalized duplicate declared titles issue one library query and do not invent a match', async () => {
  const f = await fixture('#/title/mu-1');
  f.pending('/manga/api/title/mu-1').answer({ item: { ...item, titles: {
    english: ' Example ', romaji: 'Ｅｘａｍｐｌｅ', native: 'example', alternatives: [] } }, inLibrary: false }); await flush();
  f.pending('/manga/api/reader/status').answer({ available: true }); await flush();
  f.pending(titleSeriesQuery).answer({ items: [] }); await flush();
  assert.match(f.nodes.view.textContent, /No matching readable chapter/);
  assert.equal(f.requests.filter(r => r.url.startsWith('/manga/api/reader/series?')).length, 1);
});
test('distinct long aliases sharing the bounded query prefix are requested once', async () => {
  const prefix = 'x'.repeat(100), f = await fixture('#/title/mu-1');
  f.pending('/manga/api/title/mu-1').answer({ item: { ...item, title: prefix + ' one',
    titles: { english: prefix + ' two', romaji: null, native: null, alternatives: [] } }, inLibrary: false }); await flush();
  f.pending('/manga/api/reader/status').answer({ available: true }); await flush();
  f.pending(`/manga/api/reader/series?q=${prefix}&page=1`).answer({ items: [] }); await flush();
  assert.match(f.nodes.view.textContent, /No matching readable chapter/);
  assert.equal(f.requests.filter(r => r.url.startsWith('/manga/api/reader/series?')).length, 1);
});
test('an exact title from a different source cannot stop a valid alias lookup', async () => {
  const f = await titleFixture({ publicReadingSources: true });
  f.pending('/manga/api/reader/status').answer({ available: false });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ available: true }); await flush();
  f.pending(connectedQuery('taddy-sss')).answer({ items: [{ id: 'wrong-local-series', title: item.title }] }); await flush();
  f.pending('/manga/api/reader/series?q=English+name&page=1&source=taddy-sss').answer({
    items: [{ id: publicTitleSeries, title: item.titles.english }] }); await flush();
  f.pending(`/manga/api/reader/series/${publicTitleSeries}/resume`).answer({ book: {
    ...book, id: `${publicTitleSeries}-chapter`, seriesId: publicTitleSeries, started: false, page: 1 } }); await flush();
  assert.equal(byText(f.nodes.view, 'Read').attrs.href, `#/resume/${publicTitleSeries}`);
  assert.equal(f.requests.some(r => r.url.includes('/wrong-local-series/')), false);
});
for (const change of ['route', 'account']) test(`late alias lookup cannot query another title or resume after ${change} changes`, async () => {
  const sent = [], f = await titleFixture({ publicReadingSources: true,
    embed: { command: value => sent.push(value), initialized() { return true; } } });
  f.pending('/manga/api/reader/status').answer({ available: false });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ available: true }); await flush();
  f.pending(connectedQuery('taddy-sss')).answer({ items: [] }); await flush();
  const late = f.pending('/manga/api/reader/series?q=English+name&page=1&source=taddy-sss');
  if (change === 'route') {
    f.navigate('#/search?q=elsewhere');
    f.pending(searchUrl('elsewhere')).answer({ items: [], page: 1 }); await flush();
    late.answer({ items: [] });
  } else late.answer({ code: 'account_changed' }, 409);
  await flush();
  assert.equal(f.requests.some(r => r.url.includes('q=Romanized') || r.url.includes('/resume')), false);
  if (change === 'route') assert.equal(f.window.location.hash, '#/search?q=elsewhere');
  else assert.equal(sent.at(-1), 'account-changed');
});
for (const [source, id, flag, label] of [
  ['taddy-sss', publicTitleSeries, 'publicReadingSources', 'Shared public feeds'],
  ['private', privateTitleSeries, 'privateReader', 'Private library'],
]) test(`catalogue Read finds exact chapters in ${source} even when the bundled reader is unavailable`, async () => {
  const f = await titleFixture({ [flag]: true });
  f.pending('/manga/api/reader/status').answer({ available: false }); await flush();
  await titleConnectedLibrary(f, source, { items: [{ id, title: item.title }], hasNextPage: false });
  f.pending(`/manga/api/reader/series/${id}/resume`).answer({ book: { ...book, id: `${id}-chapter`, seriesId: id, started: true, page: 2 } }); await flush();
  assert.equal(byText(f.nodes.view, 'Continue reading').attrs.href, `#/resume/${id}`);
  assert.match(f.nodes.view.textContent, new RegExp(label));
  assert.match(f.nodes.view.textContent, /Page 2 of 4/);
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
test('catalogue Read keeps matching connected editions separate with source-labelled chapter links', async () => {
  const f = await titleFixture({ publicReadingSources: true, privateReader: true });
  await titleLibrary(f, { items: [{ id: 'local-edition', title: item.title }] });
  await titleConnectedLibrary(f, 'taddy-sss', { items: [{ id: publicTitleSeries, title: item.title }] });
  await titleConnectedLibrary(f, 'private', { items: [{ id: privateTitleSeries, title: item.title }] });
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Choose reading edition').click();
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, false);
  assert.equal(options.focused, true);
  for (const [id, label] of [['local-edition', 'Sahilo library'], [publicTitleSeries, 'Shared public feeds'], [privateTitleSeries, 'Private library']]) {
    const link = find(options, n => n.tag === 'a' && n.attrs.href === `#/files/series/${id}?page=1`);
    assert(link, label); assert.match(link.attrs['aria-label'], new RegExp(label));
  }
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
});
test('catalogue Read does not query private or shared sources absent from the current account session', async () => {
  const f = await titleFixture(); await titleLibrary(f, { items: [] });
  assert.equal(f.requests.some(r => /reader\/.*[?&]source=/.test(r.url)), false);
});
test('a failed connected source does not hide a valid edition or silently select it', async () => {
  const f = await titleFixture({ publicReadingSources: true, privateReader: true });
  await titleLibrary(f, { items: [] });
  await titleConnectedLibrary(f, 'taddy-sss', { items: [{ id: publicTitleSeries, title: item.title }] });
  f.pending('/manga/api/reader/status?source=private').answer({ error: 'Unavailable' }, 503); await flush();
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Choose reading edition').click();
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.match(options.textContent, /Could not check: Private library/);
  assert(find(options, n => n.tag === 'a' && n.attrs.href === `#/files/series/${publicTitleSeries}?page=1`));
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
  byText(options, 'Retry chapter check').click(); byText(options, 'Retry chapter check')?.click();
  assert.equal(f.requests.filter(r => r.url === '/manga/api/reader/status?source=private').length, 2);
});
test('an incomplete public feed listing cannot automatically choose another edition', async () => {
  const f = await fixture('#/title/mu-1?read=1', false, { publicReadingSources: true });
  f.pending('/manga/api/title/mu-1').answer({ item, inLibrary: false }); await flush();
  await titleLibrary(f, { items: [{ id: 'local-edition', title: item.title }] });
  await titleConnectedLibrary(f, 'taddy-sss', { items: [], incomplete: true });
  assert.equal(f.window.location.hash, '#/title/mu-1?read=1');
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, false); assert.match(options.textContent, /could not be checked completely/);
  assert.equal(options.textContent.includes('null'), false);
});
test('public lookup rejects a series or chapter from another source namespace', async () => {
  const f = await titleFixture({ publicReadingSources: true }); await titleLibrary(f, { items: [] });
  await titleConnectedLibrary(f, 'taddy-sss', { items: [null, { id: 123, title: item.title }, { id: privateTitleSeries, title: item.title }] });
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
  assert.match(f.nodes.view.textContent, /No matching readable chapter/);
  const g = await titleFixture({ publicReadingSources: true }); await titleLibrary(g, { items: [] });
  await titleConnectedLibrary(g, 'taddy-sss', { items: [{ id: publicTitleSeries, title: item.title }] });
  g.pending(`/manga/api/reader/series/${publicTitleSeries}/resume`).answer({ book: { ...book, seriesId: publicTitleSeries } }); await flush();
  assert.match(g.nodes.view.textContent, /No matching readable chapter/);
});
test('connected title lookups stop at the account boundary even after a different source succeeded', async () => {
  const sent = []; const f = await titleFixture({ publicReadingSources: true, privateReader: true,
    embed: { command: value => sent.push(value), initialized() { return true; } } });
  await titleLibrary(f, { items: [{ id: 'local-edition', title: item.title }] });
  const late = f.pending('/manga/api/reader/status?source=taddy-sss');
  f.pending('/manga/api/reader/status?source=private').answer({ code: 'account_changed' }, 409); await flush();
  late.answer({ available: true }); await flush();
  assert.equal(f.nodes.view.textContent, ''); assert.equal(sent.at(-1), 'account-changed');
  assert.equal(f.requests.some(r => r.url === connectedQuery('taddy-sss') || r.url.includes('/resume')), false);
});
test('stale connected source status cannot search or navigate after leaving a title', async () => {
  const f = await titleFixture({ publicReadingSources: true }); await titleLibrary(f, { items: [] });
  const late = f.pending('/manga/api/reader/status?source=taddy-sss');
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  late.answer({ available: true }); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.'); assert.equal(f.window.location.hash, '#/search?q=new');
  assert.equal(f.requests.some(r => r.url === connectedQuery('taddy-sss') || r.url.includes('/resume')), false);
});
test('the public reading library reports incomplete provider results instead of implying a complete search', async () => {
  const f = await fixture('#/files?source=taddy-sss', false, { publicReadingSources: true });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ available: true, name: 'Shared public feeds' }); await flush();
  f.pending('/manga/api/reader/series?q=&page=1&source=taddy-sss').answer({ items: [], page: 1, incomplete: true }); await flush();
  assert.match(f.nodes.view.textContent, /Some public feeds could not be verified/);
});
test('catalogue title offers Read directly after verified chapter lookup without resetting progress', async () => {
  const f = await titleFixture();
  assert.notEqual(find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').disabled, true);
  await titleLibrary(f, { items: [{ id: 'series-1', title: ' Example ' }], hasNextPage: false });
  f.pending('/manga/api/reader/series/series-1/resume').answer({ book: { ...book, seriesId: 'series-1', page: 1, started: false } }); await flush();
  const action = byText(f.nodes.view, 'Read');
  assert.equal(action.tag, 'a'); assert.equal(action.attrs.href, '#/resume/series-1');
  assert.equal(action.attrs.target, undefined);
  assert.equal(byText(f.nodes.view, 'Chapters').attrs.href, '#/files/series/series-1?page=1');
  assert.match(f.nodes.view.textContent, /chapter and exact place are saved/);
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
test('catalogue title Continue uses saved chapter lookup and retains same-series resume intent', async () => {
  const f = await titleFixture();
  await titleLibrary(f, { items: [{ id: 'series-1', title: 'ENGLISH NAME', hasResume: true }, { id: 'series-1', title: 'Example' }] });
  f.pending('/manga/api/reader/series/series-1/resume').answer({ book: { ...book, seriesId: 'series-1', title: 'Chapter nine', page: 3, started: true, position: { offset: 0.64 } } }); await flush();
  assert.equal(byText(f.nodes.view, 'Continue reading').attrs.href, '#/resume/series-1');
  assert.match(f.nodes.view.textContent, /Chapter nine · Page 3 of 4/);
  assert.equal(f.requests.filter(r => r.url.includes('/resume')).length, 1);
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
for (const [name, items, hasNextPage] of [
  ['empty catalogue match', [], false],
  ['different work with similar title', [{ id: 'spinoff', title: 'Example: Another Story' }], false],
  ['invalid series identifier', [{ id: '../external', title: 'Example' }], false],
]) test(`title Read does not imply availability for ${name}`, async () => {
  const f = await titleFixture(); await titleLibrary(f, { items, hasNextPage });
  assert(byText(f.nodes.view, 'Reading options'));
  assert.equal(find(f.nodes.view, n => (n.tag === 'a' || n.tag === 'button') && n.textContent === 'Read'), undefined);
  assert.match(f.nodes.view.textContent, /No matching readable chapter/);
  assert.equal(byText(f.nodes.view, 'Request reading source').attrs.href, '#/requests?title=Example');
  assert.equal(byText(f.nodes.view, 'Find publisher preview').attrs.href, '#/publisher');
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
});
for (const [name, items, hasNextPage] of [
  ['ambiguous editions', [{ id: 'one', title: 'Example' }, { id: 'two', title: 'Example' }], false],
  ['incomplete search page', [{ id: 'one', title: 'Example' }], true],
]) test(`title Read requires choosing an edition for ${name}`, async () => {
  const f = await titleFixture(); await titleLibrary(f, { items, hasNextPage });
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Choose reading edition').click();
  assert(find(f.nodes.view, n => n.tag === 'a' && n.attrs.href === '#/files?q=Example&page=1'));
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
});
for (const startReading of [false, true]) test(`known edition with no automatic chapter keeps chapter access (Read intent ${startReading})`, async () => {
  const f = await titleFixture();
  if (startReading) find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').dispatch('click');
  await titleLibrary(f, { items: [{ id: 'series-1', title: 'Example' }] });
  f.pending('/manga/api/reader/series/series-1/resume').answer({ book: null }); await flush();
  assert.equal(byText(f.nodes.view, 'View chapters').attrs.href, '#/files/series/series-1?page=1');
  assert.doesNotMatch(f.nodes.view.textContent, /No full chapters are connected|No matching readable chapter/);
  assert.equal(find(f.nodes.view, n => n.tag === 'a' && n.textContent === 'Read'), undefined);
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, !startReading);
});
for (const [name, result] of [
  ['mismatched series', { book: { ...book, seriesId: 'another-series' } }],
  ['zero pages', { book: { ...book, seriesId: 'series-1', pageCount: 0 } }],
]) test(`title Read rejects ${name}`, async () => {
  const f = await titleFixture(); await titleLibrary(f, { items: [{ id: 'series-1', title: 'Example' }] });
  f.pending('/manga/api/reader/series/series-1/resume').answer(result); await flush();
  assert(byText(f.nodes.view, 'Reading options'));
  assert.equal(find(f.nodes.view, n => (n.tag === 'a' || n.tag === 'button') && n.textContent === 'Read'), undefined);
  assert.match(f.nodes.view.textContent, /No matching readable chapter/);
});
test('unconnected reader makes no title search and gives an explicit unavailable state', async () => {
  const f = await titleFixture(); f.pending('/manga/api/reader/status').answer({ available: false }); await flush();
  assert(byText(f.nodes.view, 'Reading options'));
  assert.equal(find(f.nodes.view, n => (n.tag === 'a' || n.tag === 'button') && n.textContent === 'Read'), undefined);
  assert.equal(f.requests.some(r => r.url === titleSeriesQuery), false);
});
test('unavailable title Reading options opens in-page options without pretending pages exist', async () => {
  const f = await titleFixture(); await titleLibrary(f, { items: [] });
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, true); byText(f.nodes.view, 'Reading options').dispatch('click');
  assert.equal(options.hidden, false); assert.equal(options.focused, true);
  assert.match(options.textContent, /No full chapters are connected/);
  assert.equal(f.window.location.hash, '#/title/mu-1');
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
test('a catalogue card Read resolves a verified exact series straight into the reader', async () => {
  const f = await fixture('#/title/mu-1?read=1');
  f.pending('/manga/api/title/mu-1').answer({item, inLibrary:false}); await flush();
  await titleLibrary(f, {items:[{id:'series-1',title:'Example'}]});
  f.pending('/manga/api/reader/series/series-1/resume').answer({book:{...book,seriesId:'series-1'}}); await flush();
  assert.equal(f.window.location.hash,'#/resume/series-1');
});
test('reader appearance persists for the current account without fabricating progress', async () => {
  const storage = new Map(); const f = await fixture('#/read/book-1', false, { storage });
  f.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  const theme = find(f.nodes.view, n => n.tag === 'select' && n.attrs['aria-label'] === 'Reader background');
  theme.value = 'sepia'; theme.dispatch('change');
  assert.equal(f.nodes.view.attrs['data-reader-theme'],'sepia');
  assert.match(f.nodes.view.textContent, /settings saved on this device/);
  assert.equal(f.requests.some(r=>r.options.method==='POST'),false);
  const again = await fixture('#/read/book-1', false, { storage });
  again.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  assert.equal(again.nodes.view.attrs['data-reader-theme'],'sepia');
});
test('tap page edges is opt-in, direction aware and ignores the middle', async () => {
  const f = await fixture('#/read/book-1?page=2');
  f.pending('/manga/api/reader/books/book-1').answer({...book,direction:'rtl'}); await flush();
  const image=f.nodes.view.querySelector('img'); image.getBoundingClientRect=()=>({left:0,width:100}); image.dispatch('load');
  image.dispatch('click',{clientX:5}); assert.equal(f.window.location.hash,'#/read/book-1?page=2');
  const tap=find(f.nodes.view,n=>n.tag==='select'&&n.attrs['aria-label']==='Tap edges to turn pages'); tap.value='on';tap.dispatch('change');
  image.dispatch('click',{clientX:50}); assert.equal(f.window.location.hash,'#/read/book-1?page=2');
  image.dispatch('click',{clientX:5}); assert.match(f.window.location.hash,/page=3/);
});
test('title availability retry is single-flight and does not save reading history', async () => {
  const f = await titleFixture(); f.pending('/manga/api/reader/status').answer({ error: 'Unavailable' }, 503); await flush();
  const retry = byText(f.nodes.view, 'Try again'); retry.dispatch('click'); retry.dispatch('click');
  assert.equal(f.requests.filter(r => r.url === '/manga/api/reader/status').length, 2);
  f.pending('/manga/api/reader/status').answer({ available: false }); await flush();
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
test('late title chapter lookup cannot change a newer route', async () => {
  const f = await titleFixture(); await titleLibrary(f, { items: [{ id: 'series-1', title: 'Example' }] });
  const request = f.pending('/manga/api/reader/series/series-1/resume');
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  request.answer({ book: { ...book, seriesId: 'series-1', started: true } }); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.');
  assert.equal(f.window.location.hash, '#/search?q=new');
  assert.equal(find(f.nodes.view, n => n.className === 'title-reader'), undefined);
});
for (const status of [401, 409]) test(`title lookup respects account boundary ${status}`, async () => {
  const sent = []; const f = await titleFixture({ embed: { command: value => sent.push(value), initialized() { return true; } } });
  f.pending('/manga/api/reader/status').answer({ code: status === 409 ? 'account_changed' : 'auth_required' }, status); await flush();
  assert.equal(f.nodes.view.textContent, '');
  assert.equal(sent.at(-1), status === 409 ? 'account-changed' : 'auth-required');
});
test('title reader stays English for legacy Arabic interface links', async () => {
  const f = await titleFixture({ lang: 'ar' }); await titleLibrary(f, { items: [{ id: 'series-1', title: 'Example' }] });
  f.pending('/manga/api/reader/series/series-1/resume').answer({ book: { ...book, seriesId: 'series-1', started: true } }); await flush();
  assert.equal(byText(f.nodes.view, 'Continue reading').attrs.href, '#/resume/series-1');
  assert.equal(find(f.nodes.view, n => n.className === 'title-reader').attrs.dir, 'ltr');
});

const conflictBook = { ...book, page: 3, seriesId: 'series-1', resumeConflict: {
  reason: 'different_progress', source: { page: 3, completed: false },
  local: { page: 2, completed: false, position: { offset: 0.63, mode: 'paged', direction: 'rtl', fit: 'width' } },
} };
test('conflicting progress loads no image and performs no save until an explicit current choice', async () => {
  let tracked;
  const f = await fixture('#/read/book-1?page=1&start=1', false, { position: { track(options) { tracked = options; return { start() {}, cleanup() {} }; } } });
  f.pending('/manga/api/reader/books/book-1').answer(conflictBook); await flush();
  assert.match(f.nodes.view.textContent, /order is unknown/);
  assert.equal(find(f.nodes.view, node => node.tag === 'img'), undefined);
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
  const choose = byText(f.nodes.view, 'Use Sahilo place · Page 2'); choose.click(); choose.click();
  assert.equal(f.requests.filter(r => r.url === '/manga/api/reader/books/book-1').length, 2);
  f.pending('/manga/api/reader/books/book-1').answer(conflictBook); await flush();
  assert.equal(tracked.startOffset, 0.63, 'explicit saved choice supersedes Start over');
  assert.equal(find(f.nodes.view, node => node.attrs['aria-label'] === 'Reading direction').value, 'rtl');
  tracked.onPosition(0.63);
  const save = f.pending('/manga/api/reader/books/book-1/progress', 'POST');
  assert.equal(JSON.parse(save.options.body).page, 2);
});
test('source conflict choice never reuses a different local page offset', async () => {
  let tracked;
  const f = await fixture('#/read/book-1', false, { position: { track(options) { tracked = options; return { start() {}, cleanup() {} }; } } });
  f.pending('/manga/api/reader/books/book-1').answer(conflictBook); await flush();
  byText(f.nodes.view, 'Use library place · Page 3').click();
  f.pending('/manga/api/reader/books/book-1').answer(conflictBook); await flush();
  assert.equal(tracked.startOffset, 0);
});
test('a changed conflict snapshot requires a fresh choice; old choice after navigation does nothing', async () => {
  const f = await fixture('#/read/book-1'); f.pending('/manga/api/reader/books/book-1').answer(conflictBook); await flush();
  byText(f.nodes.view, 'Use Sahilo place · Page 2').click();
  f.pending('/manga/api/reader/books/book-1').answer({ ...conflictBook, resumeConflict: { ...conflictBook.resumeConflict, source: { page: 3, completed: true } } }); await flush();
  assert.match(f.nodes.view.textContent, /Choose your saved place/); assert.equal(find(f.nodes.view, n => n.tag === 'img'), undefined);
  const old = byText(f.nodes.view, 'Use Sahilo place · Page 2'); const count = f.requests.length;
  f.navigate('#/library'); old.click(); assert.equal(f.requests.length, count + 1);
});
test('uncertain save reports possible library acceptance instead of claiming nothing saved', async () => {
  let tracked;
  const f = await fixture('#/read/book-1', false, { position: { track(options) { tracked = options; return { start() {}, cleanup() {} }; } } });
  f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); tracked.onPosition(0.3);
  f.pending('/manga/api/reader/books/book-1/progress', 'POST').answer({ code: 'reader_save_uncertain', error: 'This save could not be confirmed.' }, 503); await flush();
  assert.match(f.nodes.view.textContent, /Save not confirmed.*library may have saved/);
  assert(!f.nodes.view.textContent.includes('Reading progress was not saved.'));
});
test('a lost save response is unconfirmed, not proof the library did not save', async () => {
  let tracked;
  const f = await fixture('#/read/book-1', false, { position: { track(options) { tracked = options; return { start() {}, cleanup() {} }; } } });
  f.pending('/manga/api/reader/books/book-1').answer(book); await flush(); tracked.onPosition(0.4);
  f.pending('/manga/api/reader/books/book-1/progress', 'POST').fail(new Error('Connection closed'));
  await flush(); assert.match(f.nodes.view.textContent, /Save not confirmed.*library may have saved/);
});

test('title conflict action stays English and requires a saved-place choice', async () => {
  const f = await titleFixture({ lang: 'ar' });
  await titleLibrary(f, { items: [{ id: 'series-1', title: 'Example' }] });
  f.pending('/manga/api/reader/series/series-1/resume').answer({ book: conflictBook }); await flush();
  assert.equal(byText(f.nodes.view, 'Choose saved place').attrs.href, '#/resume/series-1');
  assert.match(f.nodes.view.textContent, /No position is selected automatically/);
  assert.equal(find(f.nodes.view, n => n.className === 'title-reader').attrs.dir, 'ltr');
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
test('saved-place conflict prompt stays English for legacy Arabic interface links', async () => {
  const f = await fixture('#/read/book-1', false, { lang: 'ar' });
  f.pending('/manga/api/reader/books/book-1').answer(conflictBook); await flush();
  assert.ok(byText(f.nodes.view, 'Choose your saved place'));
  assert.ok(byText(f.nodes.view, 'Use Sahilo place · Page 2'));
  assert.equal(find(f.nodes.view, node => node.tag === 'img'), undefined);
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});

// The landing shelf must contain real pages, not metadata-only title suggestions.
test('Manga landing opens the readable library without a catalogue fetch', async () => {
  const f = await fixture('#/');
  assert(!f.requests.some(r => r.url.startsWith('/manga/api/home')));
  f.pending('/manga/api/reader/status').answer({ available: true, name: 'Read in Streamio' }); await flush();
  f.pending('/manga/api/reader/series?q=&page=1').answer({ items: [{ id: 'ready-series', title: 'Readable series' }], page: 1, hasNextPage: false }); await flush();
  assert.equal(byText(f.nodes.view, 'Read').attrs.href, '#/resume/ready-series');
  assert.equal(f.nodes['search-form'].hidden, true);
});

test('publisher entry waits for exact ISBN and isolates its third-party viewer', async () => {
  const f = await fixture('#/publisher');
  assert.equal(f.nodes.view.querySelector('iframe'), undefined);
  f.navigate('#/publisher?isbn=123');
  assert.equal(f.nodes.view.querySelector('iframe'), undefined);
  assert.match(f.nodes.status.textContent, /valid 10- or 13-digit ISBN/);
  f.navigate('#/publisher?isbn=9781613138229');
  const frame = f.nodes.view.querySelector('iframe');
  assert.equal(frame.attrs.sandbox, 'allow-scripts');
  assert.equal(frame.attrs.src, '/publisher-preview/?isbn=9781613138229');
  assert(!f.requests.some(request => request.url.includes('google')));
});

test('publisher preview saves only validated frame progress by account and clears on route change', async () => {
  const f = await fixture('#/publisher?isbn=9781613138229');
  const frame = f.nodes.view.querySelector('iframe');
  frame.contentWindow = {};
  const data = { type: 'streamio-publisher-preview', isbn: '9781613138229', status: 'loaded', page: 8 };
  f.message({ source: {}, origin: 'null', data });
  f.message({ source: frame.contentWindow, origin: 'https://attacker.invalid', data });
  f.message({ source: frame.contentWindow, origin: 'null', data: { ...data, isbn: '9784088725093' } });
  f.message({ source: frame.contentWindow, origin: 'null', data: { ...data, page: 999999 } });
  assert.equal(f.storage.size, 0);
  f.message({ source: frame.contentWindow, origin: 'null', data });
  assert.equal(f.storage.size, 1);
  assert.equal(JSON.parse(f.storage.get(`streamio-publisher-preview:v1:${'a'.repeat(64)}`))[0].page, 8);
  f.navigate('#/publisher?isbn=9781613138229');
  assert.match(f.nodes.view.querySelector('iframe').attrs.src, /page=8/);
  f.message({ source: frame.contentWindow, origin: 'null', data: { ...data, page: 9 } });
  assert.equal(JSON.parse([...f.storage.values()][0])[0].page, 8);
  const clear = find(f.nodes.view, node => node.tag === 'button' && node.textContent === 'Forget saved preview page');
  clear.dispatch('click');
  assert.deepEqual(JSON.parse([...f.storage.values()][0]), []);
  f.navigate('#/publisher');
  f.message({ source: frame.contentWindow, origin: 'null', data });
  assert.deepEqual(JSON.parse([...f.storage.values()][0]), []);
});

const publicSeriesId = 'taddy-sss-00000001-0000-4000-8000-000000000000';
const publicBookId = publicSeriesId + '_00000002-0000-4000-8000-000000000000';
const publicFeedUrl = 'https://taddy.org/feeds/sss/comicseries/' + publicSeriesId.slice(10);
const originalPage = 'https://ay1.taddy.org/00000001-0000-4000-8000-000000000000/00000002-0000-4000-8000-000000000000/00000003-0000-4000-8000-000000000000/story.webp';
const publicList = '/manga/api/sources/public';
test('Sources verifies a new public feed once, displays original rights and preserves add errors', async () => {
  const f = await fixture('#/sources', false, { publicReadingSources: true });
  f.pending(publicList).answer({ entries: [] }); await flush();
  const form = f.nodes.view.querySelector('form');
  const input = f.nodes.view.querySelector('input');
  input.value = publicFeedUrl;
  form.dispatch('submit'); form.dispatch('submit');
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  const first = f.pending(publicList, 'POST');
  assert.deepEqual(JSON.parse(first.options.body), { url: publicFeedUrl });
  first.answer({ error: 'Feed could not be verified.' }, 422); await flush();
  assert.equal(input.value, publicFeedUrl);
  assert.match(f.nodes.view.textContent, /Feed could not be verified/);
  form.dispatch('submit');
  f.pending(publicList, 'POST').answer({ duplicate: false }, 201); await flush();
  f.pending(publicList).answer({ entries: [{ available: true, title: 'Example', seriesId: publicSeriesId, sourceUrl: publicFeedUrl, attribution: 'By Creator' }] });
  await flush();
  assert.equal(input.value, '');
  assert.equal(find(f.nodes.view, n => n.attrs.href === publicFeedUrl).attrs.rel, 'noopener noreferrer');
  assert(find(f.nodes.view, n => n.attrs.href === '#/resume/' + publicSeriesId));
  assert.match(f.nodes.view.textContent, /downloads are unavailable/i);
  assert(!find(f.nodes.view, n => n.textContent === 'Remove shared feed'));
});
test('Read now keeps explicitly selected public source during search and pagination', async () => {
  const f = await fixture('#/files?q=story&page=2&source=taddy-sss', false, { publicReadingSources: true });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ available: true, name: 'Shared public feeds' }); await flush();
  f.pending('/manga/api/reader/series?q=story&page=2&source=taddy-sss').answer({ items: [{ id: publicSeriesId, title: 'Public Story', hasResume: true }], page: 2, hasNextPage: true }); await flush();
  assert(find(f.nodes.view, n => n.attrs.href === '#/resume/' + publicSeriesId && n.textContent === 'Continue reading'));
  assert.equal(byText(f.nodes.view, 'Next results').attrs.href, '#/files?q=story&page=3&source=taddy-sss');
  f.nodes.view.querySelector('input').value = 'new';
  f.nodes.view.querySelector('form').dispatch('submit');
  assert.equal(f.window.location.hash, '#/files?q=new&page=1&source=taddy-sss');
});
test('public reader renders only the original page bound to this chapter and never offers archive downloads', async () => {
  const f = await fixture('#/read/' + publicBookId, false, { publicReadingSources: true });
  f.pending('/manga/api/reader/books/' + publicBookId).answer({ ...book, id: publicBookId, seriesId: publicSeriesId, page: 1, sourceUrl: publicFeedUrl, pageDelivery: 'original-url', downloadable: true });
  await flush();
  const image = find(f.nodes.view, n => n.tag === 'img' && n.className === 'reader-page');
  assert.equal(image.src, undefined);
  assert(!find(f.nodes.view, n => n.textContent === 'Download this chapter'));
  f.pending('/manga/api/reader/books/' + publicBookId + '/page-source/1').answer({ url: originalPage });
  await flush();
  assert.equal(image.src, originalPage);
  assert.equal(image.attrs.referrerpolicy, 'no-referrer');
  assert(find(f.nodes.view, n => n.attrs.href === publicFeedUrl));
  const credits = find(f.nodes.view, n => n.tag === 'details' && n.textContent.includes('Credits & source permissions'));
  assert(credits);
  assert.equal(credits.attrs.open, undefined);
  assert(find(credits, n => n.attrs.href === publicFeedUrl));
  assert.match(credits.textContent, /Display permissions/);
  assert.match(credits.textContent, /Taddy policy/);
  assert(f.nodes.view.children.indexOf(credits) > f.nodes.view.children.indexOf(image));
  assert(!f.requests.some(r => /\/(pages|download)\b/.test(r.url)));
  image.dispatch('load'); await flush();
  assert.equal(JSON.parse(f.pending('/manga/api/reader/books/' + publicBookId + '/progress', 'POST').options.body).page, 1);
});
test('public image metadata cannot substitute a different origin or issue', async () => {
  for (const url of [originalPage.replace('ay1.taddy.org', 'ay1.taddy.org.attacker.test'),
    originalPage.replace('00000002', '00000006'), originalPage + '?query=blocked']) {
    const f = await fixture('#/read/' + publicBookId, false, { publicReadingSources: true });
    f.pending('/manga/api/reader/books/' + publicBookId).answer({ ...book, id: publicBookId, seriesId: publicSeriesId, page: 1, pageDelivery: 'original-url' });
    await flush();
    f.pending('/manga/api/reader/books/' + publicBookId + '/page-source/1').answer({ url }); await flush();
    assert.equal(find(f.nodes.view, n => n.tag === 'img').src, undefined);
    assert.match(f.nodes.view.textContent, /unsupported page/);
    assert(!f.requests.some(r => r.options.method === 'POST'));
  }
});

for (const mode of ['paged', 'webtoon']) test(`Start over clears finished state only after a readable first page in ${mode}`, async () => {
  let tracking;
  const config = mode === 'paged' ? {position:{track(options){tracking=options;return{start(){},cleanup(){}};}}} :
    {webtoon:{create(options){tracking=options;return{element:new Element('section'),start(){},cleanup(){}};}}};
  const f=await fixture('#/read/book-1?page=1&start=1',false,config);
  f.pending('/manga/api/reader/books/book-1').answer({...book,page:4,completed:true,layout:mode});await flush();
  assert.equal(f.requests.some(r=>r.options.method==='POST'),false);
  if(mode==='paged')tracking.onPosition(0.2);else tracking.onProgress(1,0.2);
  const payload=JSON.parse(f.pending('/manga/api/reader/books/book-1/progress','POST').options.body);
  assert.equal(payload.page,1);assert.equal(payload.completed,false);
});
for (const mode of ['paged', 'webtoon']) test(`finishing the loaded last page is explicit, serialized and retryable in ${mode}`,async()=>{
  let tracking;
  const config=mode==='paged'?{position:{track(options){tracking=options;return{start(){},cleanup(){}};}}}:{webtoon:{create(options){tracking=options;return{element:new Element('section'),start(){},cleanup(){}};}}};
  const f=await fixture('#/read/book-1?page=4',false,config);
  f.pending('/manga/api/reader/books/book-1').answer({...book,layout:mode});await flush();
  const sample=offset=>mode==='paged'?tracking.onPosition(offset):tracking.onProgress(4,offset);
  const finish=byText(f.nodes.view,'Mark chapter finished');assert(finish);assert.equal(finish.disabled,true);
  sample(0.8);assert.equal(finish.disabled,false);finish.dispatch('click');finish.dispatch('click');
  const first=f.pending('/manga/api/reader/books/book-1/progress','POST');assert.equal(JSON.parse(first.options.body).completed,false);first.answer({});await flush();
  let save=f.pending('/manga/api/reader/books/book-1/progress','POST');assert.equal(JSON.parse(save.options.body).completed,true);save.answer({error:'Save unavailable'},503);await flush();
  assert.match(finish.textContent,/not confirmed/i);const retry=byText(f.nodes.view,'Retry saving progress');assert.equal(retry.hidden,false);retry.dispatch('click');
  save=f.pending('/manga/api/reader/books/book-1/progress','POST');assert.equal(JSON.parse(save.options.body).completed,true);save.answer({});await flush();assert.equal(finish.textContent,'Chapter finished');
  sample(0.9);assert.equal(JSON.parse(f.pending('/manga/api/reader/books/book-1/progress','POST').options.body).completed,true);
});
test('an unseen or earlier page cannot be marked finished and stale controls cannot submit after navigation',async()=>{
  let tracking;
  const f=await fixture('#/read/book-1?page=2',false,{position:{track(options){tracking=options;return{start(){},cleanup(){}};}}});
  f.pending('/manga/api/reader/books/book-1').answer(book);await flush();const finish=byText(f.nodes.view,'Mark chapter finished');assert(finish);finish.dispatch('click');tracking.onPosition(0.5);finish.dispatch('click');
  assert.equal(finish.disabled,true);assert.equal(f.requests.filter(r=>r.options.method==='POST').length,1);
  const first=f.pending('/manga/api/reader/books/book-1/progress','POST');assert.equal(JSON.parse(first.options.body).completed,false);
  f.navigate('#/search?q=new');f.pending(searchUrl('new')).answer({page:1,items:[]});await flush();finish.dispatch('click');first.answer({});await flush();assert.equal(f.requests.filter(r=>r.options.method==='POST').length,1);assert.equal(f.nodes.status.textContent,'No results.');
});

test('title keeps in-site reading outside the collapsed catalogue and external-source details',async()=>{
  const f=await fixture('#/title/mu-1');f.pending('/manga/api/title/mu-1').answer({item,inLibrary:false});await flush();
  const details=find(f.nodes.view,n=>n.className==='title-details');assert.equal(details.tag,'details');assert.equal(details.attrs.open,undefined);
  const read=byText(f.nodes.view,'Read');assert(read);assert.equal(find(details,n=>n===read),undefined);
  assert(find(details,n=>n.tag==='a'&&n.attrs.href?.startsWith('tachimanga:')));
  assert(byText(details,'About & reading sources'));
});

const quickSourceId = 'ffccf57d-0959-4eef-90dc-a8fe1c402deb';
const quickSourceUrl = `https://taddy.org/feeds/sss/comicseries/${quickSourceId}`;
const quickEntry = { id: quickSourceId, title: 'Infinite Colours', available: true, seriesId: `taddy-sss-${quickSourceId}`,
  sourceUrl: quickSourceUrl, attribution: 'By the original creator', chapters: 18 };
const quickButton = f => find(f.nodes.view, n => n.tag === 'button' && n.attrs['aria-label'] === 'Add Infinite Colours for all readers');
const sourceRead = f => find(f.nodes.view, n => n.tag === 'a' && n.attrs['aria-label'] === 'Read Infinite Colours');
async function quickFixture(owner = false, entries = []) {
  const f = await fixture('#/sources', owner, { publicReadingSources: true });
  assert.equal(quickButton(f).disabled, true, 'wait for current shared-source state');
  f.pending(publicList).answer({ entries, canRemove: owner }); await flush(); return f;
}
test('quick add lets an ordinary reader install the listed source with one click and no URL input', async () => {
  const f = await quickFixture();
  const card = find(f.nodes.view, n => n.attrs['data-source-id'] === quickSourceId);
  const button = quickButton(f); assert.equal(button.textContent, '+');
  const details = find(f.nodes.view, n => n.className === 'source-url-option'); assert.equal(details.attrs.open, undefined);
  button.dispatch('click'); button.dispatch('click'); f.nodes.view.querySelector('form').dispatch('submit');
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  assert.equal(button.textContent, '…'); assert.equal(button.attrs['aria-busy'], 'true'); assert.equal(button.disabled, true);
  const post = f.pending(publicList, 'POST'); assert.deepEqual(JSON.parse(post.options.body), { url: quickSourceUrl });
  assert.equal(post.options.headers['X-Streamio-Account'], 'a'.repeat(64));
  post.answer({ entry: quickEntry, duplicate: false }, 201); await flush();
  f.pending(publicList).answer({ entries: [quickEntry] }); await flush();
  assert.match(f.nodes.view.textContent, /✓ Added · Online/);
  assert.equal(quickButton(f), undefined); assert(sourceRead(f).focused);
  assert.equal(sourceRead(f).attrs.href, '#/resume/' + quickEntry.seriesId);
  assert.match(f.nodes.view.textContent, /18 chapters/);
  assert.equal(find(f.nodes.view, n => n.textContent === 'Remove shared feed'), undefined);
  assert.notEqual(find(f.nodes.view, n => n.attrs['data-source-id'] === quickSourceId), card);
});
test('already-shared suggested source renders once and never offers a duplicate install', async () => {
  const f = await quickFixture(false, [quickEntry]);
  assert.equal(quickButton(f), undefined); assert(sourceRead(f));
  const list = find(f.nodes.view, n => n.attrs['aria-label'] === 'Public comic sources');
  assert.equal(list.children.filter(n => n.attrs['data-source-id'] === quickSourceId).length, 1);
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 0);
});
test('multiple suggested feeds share the verification lock and enable only the verified edition', async () => {
  const f = await quickFixture();
  const id = 'e418408c-2d72-4a5b-8765-46df6b724d53';
  const title = 'Dreams Broken : Purpose';
  const button = () => find(f.nodes.view, n => n.attrs['aria-label'] === `Add ${title} for all readers`);
  const monvana = () => find(f.nodes.view, n => n.attrs['aria-label'] === 'Add Monvana for all readers');
  assert(button()); assert(monvana());
  button().dispatch('click'); monvana().dispatch('click');
  assert.equal(monvana().disabled, true); assert.equal(quickButton(f).disabled, true);
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  const post = f.pending(publicList, 'POST');
  assert.deepEqual(JSON.parse(post.options.body), { url: `https://taddy.org/feeds/sss/comicseries/${id}` });
  const entry = { ...quickEntry, id, title, seriesId: `taddy-sss-${id}`, sourceUrl: `https://taddy.org/feeds/sss/comicseries/${id}`, chapters: 7 };
  post.answer({ entry, duplicate: false }, 201); await flush();
  f.pending(publicList).answer({ entries: [entry] }); await flush();
  const read = find(f.nodes.view, n => n.attrs['aria-label'] === `Read ${title}`);
  assert.equal(read.attrs.href, `#/resume/taddy-sss-${id}`); assert(read.focused);
  assert.equal(button(), undefined); assert.equal(monvana().disabled, false);
  assert.equal(find(f.nodes.view, n => n.attrs['aria-label'] === 'Read Monvana'), undefined);
  assert.equal(quickButton(f).disabled, false);
});
test('unavailable installed source remains Added without a misleading Read button', async () => {
  const f = await quickFixture(false, [{ ...quickEntry, available: false }]);
  assert.match(f.nodes.view.textContent, /Added · Unavailable/);
  assert.equal(sourceRead(f), undefined); assert.equal(quickButton(f), undefined);
});
test('quick-add provider/rate-limit errors keep retry possible without claiming installation', async () => {
  const f = await quickFixture(); const button = quickButton(f);
  button.dispatch('click'); f.pending(publicList, 'POST').answer({ error: 'Too many source additions. Try again shortly.', code: 'source_rate_limited' }, 429); await flush();
  assert.equal(button.disabled, false); assert.equal(button.textContent, '+');
  assert.match(f.nodes.view.textContent, /Too many source additions/); assert.equal(sourceRead(f), undefined);
  button.dispatch('click'); f.pending(publicList, 'POST').answer({ duplicate: true, entry: quickEntry }); await flush();
  f.pending(publicList).answer({ entries: [quickEntry] }); await flush();
  assert.match(f.nodes.view.textContent, /already shared/); assert(sourceRead(f));
});
test('failed shared-source load requires a successful retry before quick add', async () => {
  const f = await fixture('#/sources', false, { publicReadingSources: true });
  f.pending(publicList).answer({ error: 'Source list unavailable.' }, 503); await flush();
  assert.equal(quickButton(f).disabled, true);
  const retry = find(f.nodes.view, n => n.textContent === 'Retry shared feeds'); assert.equal(retry.hidden, false);
  retry.dispatch('click'); f.pending(publicList).answer({ entries: [] }); await flush();
  assert.equal(quickButton(f).disabled, false); assert.equal(retry.hidden, true);
});
test('confirmed addition survives a failed list refresh with an honest retry notice', async () => {
  const f = await quickFixture(); quickButton(f).dispatch('click');
  f.pending(publicList, 'POST').answer({ entry: quickEntry, duplicate: false }, 201); await flush();
  f.pending(publicList).answer({ error: 'Temporary source list failure.' }, 503); await flush();
  assert.match(f.nodes.view.textContent, /Source added.*Could not refresh/);
  assert(sourceRead(f)); assert.equal(quickButton(f), undefined);
});
test('late quick-add response cannot change a newer route or start a stale list refresh', async () => {
  const f = await quickFixture(); quickButton(f).dispatch('click'); const post = f.pending(publicList, 'POST');
  f.navigate('#/search?q=new'); f.pending(searchUrl('new')).answer({ page: 1, items: [] }); await flush();
  post.answer({ entry: quickEntry, duplicate: false }, 201); await flush();
  assert.equal(f.nodes.status.textContent, 'No results.');
  assert.equal(f.requests.filter(r => r.url === publicList && !r.options.method).length, 1);
  assert.equal(sourceRead(f), undefined); assert.equal(post.options.signal.aborted, true);
});
test('quick add respects account changes and clears old account actions', async () => {
  const f = await quickFixture(); quickButton(f).dispatch('click');
  f.pending(publicList, 'POST').answer({ error: 'Account changed.', code: 'account_changed' }, 409); await flush();
  assert.equal(f.nodes.view.textContent, ''); assert.match(f.nodes.status.textContent, /account changed/i);
});
test('owner removal keeps its explicit confirmation and prevents quick re-add of a removed suggestion', async () => {
  const f = await quickFixture(true, [quickEntry]);
  find(f.nodes.view, n => n.textContent === 'Remove shared feed').dispatch('click');
  const confirm = find(f.nodes.view, n => n.textContent === 'Confirm removal'); assert.equal(confirm.hidden, false);
  assert.equal(f.requests.filter(r => r.options.method === 'DELETE').length, 0);
  confirm.dispatch('click'); confirm.dispatch('click');
  f.pending(`${publicList}/${quickSourceId}`, 'DELETE').answer({ removed: true }); await flush();
  f.pending(publicList).answer({ entries: [], canRemove: true }); await flush();
  const unavailable = find(f.nodes.view, n => n.attrs['aria-label'] === 'Infinite Colours unavailable');
  assert.equal(unavailable.disabled, true); assert.equal(sourceRead(f), undefined);
  assert.equal(f.requests.filter(r => r.options.method === 'DELETE').length, 1);
});
test('owner-removed feed from another session cannot be re-added through a suggestion', async () => {
  const f = await quickFixture(); quickButton(f).dispatch('click');
  f.pending(publicList, 'POST').answer({ error: 'This source was removed by the site owner.', code: 'source_removed' }, 410); await flush();
  assert.equal(find(f.nodes.view, n => n.attrs['aria-label'] === 'Infinite Colours unavailable').disabled, true);
  assert.equal(sourceRead(f), undefined);
});

// Default source view stays compact while secondary controls remain reachable.
function visibleSourceText(node) {
  if (!(node instanceof Element)) return String(node);
  if (node.hidden) return '';
  const children = node.tag === 'details' && !node.attrs.open
    ? node.children.filter(child => child instanceof Element && child.tag === 'summary') : node.children;
  return children.map(visibleSourceText).join(' ');
}
test('source suggestions expose one icon action and keep URL/credits in collapsed details', async () => {
  const f = await quickFixture();
  const card = find(f.nodes.view, n => n.attrs['data-source-id'] === quickSourceId);
  const button = quickButton(f); assert.equal(button.textContent, '+');
  assert.equal(button.attrs.title, 'Add Infinite Colours for all readers');
  assert.match(visibleSourceText(f.nodes.view), /shared.*readers/i);
  assert.doesNotMatch(visibleSourceText(card), /Original feed|Independent webcomic|Suggested|Display permissions|Shared|Added/);
  const options = find(f.nodes.view, n => n.tag === 'details' && find(n, c => c.attrs.id === 'public-comic-feed'));
  assert(options); assert.equal(options.attrs.open, undefined);
  assert.doesNotMatch(visibleSourceText(f.nodes.view), /Taddy SSS feed URL/);
  const details = find(card, n => n.tag === 'details'); assert(details); assert.equal(details.attrs.open, undefined);
  assert(find(details, n => n.tag === 'a' && n.attrs.href === quickSourceUrl));
});
test('installed source keeps Read primary and owner removal secondary without losing attribution', async () => {
  const f = await quickFixture(true, [quickEntry]);
  const card = find(f.nodes.view, n => n.attrs['data-source-id'] === quickSourceId);
  const details = find(card, n => n.tag === 'details'); assert(details);
  assert.equal(find(details, n => n === sourceRead(f)), undefined);
  assert.match(visibleSourceText(card), /Read/);
  assert.doesNotMatch(visibleSourceText(card), /Remove shared feed|By the original creator|Original feed/);
  assert.match(details.textContent, /By the original creator/);
  assert(find(details, n => n.tag === 'button' && n.textContent === 'Remove shared feed'));
});


test('pending Read remembers intent and opens the verified chapter without a second click', async () => {
  const f = await titleFixture();
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').click();
  await titleLibrary(f, { items: [{ id: 'series-1', title: item.title }] });
  f.pending('/manga/api/reader/series/series-1/resume').answer({ book: { ...book, seriesId: 'series-1' } }); await flush();
  assert.equal(f.window.location.hash, '#/resume/series-1');
  assert.equal(f.requests.some(r => r.options.method === 'POST'), false);
});
test('catalogue cards offer Find chapters until an authorized chapter is verified', async () => {
  const f = await fixture('#/search?q=Example');
  f.pending(searchUrl('Example')).answer({ items: [item], page: 1, hasNextPage: false }); await flush();
  const action = find(f.nodes.view, n => n.className === 'card-read button');
  assert.equal(action.textContent, 'Find chapters');
  assert.equal(action.attrs['aria-label'], 'Find chapters for Example');
  assert.equal(action.attrs.href, '#/title/mu-1?read=1');
});
test('chosen editions offer direct Read or Continue and retain separate chapter lists', async () => {
  const f = await titleFixture({ publicReadingSources: true });
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').click();
  await titleLibrary(f, { items: [{ id: 'series-1', title: item.title, hasResume: true }] });
  await titleConnectedLibrary(f, 'taddy-sss', { items: [{ id: publicTitleSeries, title: item.title }] });
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, false);
  const resumed = find(options, n => n.attrs.href === '#/resume/series-1');
  assert(resumed); assert.equal(resumed.textContent, 'Continue reading');
  assert.match(resumed.attrs['aria-label'], /Sahilo library/);
  const publicRead = find(options, n => n.attrs.href === `#/resume/${publicTitleSeries}`);
  assert(publicRead); assert.equal(publicRead.textContent, 'Read');
  assert.match(publicRead.attrs['aria-label'], /Shared public feeds/);
  assert(find(options, n => n.attrs.href === '#/files/series/series-1?page=1'));
  assert(find(options, n => n.attrs.href === `#/files/series/${publicTitleSeries}?page=1`));
  assert.equal(f.window.location.hash, '#/title/mu-1');
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
});
test('a partial chapter check lets the user explicitly read the known edition without auto-selecting it', async () => {
  const f = await titleFixture({ publicReadingSources: true });
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').click();
  await titleLibrary(f, { items: [{ id: 'series-1', title: item.title }] });
  f.pending('/manga/api/reader/status?source=taddy-sss').answer({ error: 'Unavailable' }, 503); await flush();
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, false);
  assert(find(options, n => n.attrs.href === '#/resume/series-1'));
  assert.match(options.textContent, /Could not check: Shared public feeds/);
  assert.equal(f.window.location.hash, '#/title/mu-1');
  assert.equal(f.requests.some(r => r.url.includes('/resume')), false);
});


for (const leave of ['route', 'account']) test(`pending Read intent cannot navigate after a ${leave} change`, async () => {
  const sent = [];
  const f = await titleFixture({ embed: { navigate: value => sent.push(value), command: value => sent.push(value), initialized() { return true; } } });
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').click();
  await titleLibrary(f, { items: [{ id: 'series-1', title: item.title }] });
  const resume = f.pending('/manga/api/reader/series/series-1/resume');
  if (leave === 'route') {
    f.navigate('#/search?q=new');
    f.pending(searchUrl('new')).answer({ items: [], page: 1 }); await flush();
    resume.answer({ book: { ...book, seriesId: 'series-1' } });
  } else resume.answer({ code: 'account_changed' }, 409);
  await flush();
  assert.equal(sent.some(value => value.startsWith('/resume/') || value.startsWith('/read/')), false);
  if (leave === 'account') assert.equal(sent.at(-1), 'account-changed');
});
test('pending Read does not promise a chapter when the verified availability result is empty', async () => {
  const f = await titleFixture();
  find(f.nodes.view, n => n.tag === 'button' && n.textContent === 'Read').click();
  await titleLibrary(f, { items: [] });
  assert.equal(f.window.location.hash, '#/title/mu-1');
  assert(byText(f.nodes.view, 'Reading options'));
  assert.equal(find(f.nodes.view, n => (n.tag === 'a' || n.tag === 'button') && n.textContent === 'Read'), undefined);
  const options = find(f.nodes.view, n => n.attrs['aria-label'] === 'Reading options for Example');
  assert.equal(options.hidden, false);
  assert.match(options.textContent, /No full chapters are connected/);
});

test('fit page deducts current toolbar height and releases its resize observer on navigation', async () => {
  let notify, disconnected = false; const observed = [];
  class GeometryObserver { constructor(callback) { notify = callback; } observe(node) { observed.push(node); } disconnect() { disconnected = true; } }
  const f = await fixture('#/read/book-1', false, { viewport: { height: 286 }, ResizeObserver: GeometryObserver });
  f.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  const controls = f.nodes.view.querySelector('.reader-controls'), image = f.nodes.view.querySelector('img');
  controls.getBoundingClientRect = () => ({ height: 74 });
  const fit = find(f.nodes.view, node => node.attrs['aria-label'] === 'Page size');
  fit.value = 'page'; fit.dispatch('change');
  assert.equal(image.style['--reader-controls-space'], '114px');
  assert.ok(observed.includes(controls)); assert.equal(observed.length, 1);
  f.window.innerHeight = 390; controls.getBoundingClientRect = () => ({ height: 118 }); notify();
  assert.equal(image.style['--reader-controls-space'], '158px');
  fit.value = 'width'; fit.dispatch('change'); assert.equal(image.attrs['data-fit'], 'width');
  f.navigate('#/files'); assert.equal(disconnected, true);
  const before = image.style['--reader-controls-space']; controls.getBoundingClientRect = () => ({ height: 200 }); notify(); assert.equal(image.style['--reader-controls-space'], before);
});

test('fit-page aligns once on entry or explicit selection, never on geometry updates or fit-width entry', async () => {
  for (const initialFit of ['page', 'width']) {
    let notify, tracked;
    class GeometryObserver { constructor(callback) { notify = callback; } observe() {} disconnect() {} }
    const f = await fixture('#/read/book-1', false, { viewport: { height: 286 }, ResizeObserver: GeometryObserver,
      position: { track(options) { tracked = options; return { start() {}, cleanup() {} }; } } });
    f.pending('/manga/api/reader/books/book-1').answer({ ...book, position: { offset: 0.72, mode: 'paged', direction: 'rtl', fit: initialFit } }); await flush();
    const controls = f.nodes.view.querySelector('.reader-controls'), image = f.nodes.view.querySelector('img');
    controls.getBoundingClientRect = () => ({ height: 74 }); notify();
    image.complete = true; image.naturalWidth = 640; image.dispatch('load');
    assert.equal(tracked.startOffset, 0.72);
    assert.equal(image.scrollCount || 0, initialFit === 'page' ? 1 : 0);
    assert.equal(image.style.scrollMarginTop, '98px');
    const count = image.scrollCount || 0; notify(); assert.equal(image.scrollCount || 0, count);
    const fit = find(f.nodes.view, node => node.attrs['aria-label'] === 'Page size');
    fit.value = 'page'; fit.dispatch('change'); assert.equal(image.scrollCount, count + 1);
    fit.value = 'width'; fit.dispatch('change'); assert.equal(image.scrollCount, count + 1);
    f.navigate('#/files'); image.dispatch('load'); notify(); assert.equal(image.scrollCount, count + 1);
  }
});

test('legacy reader API names use the active library label without a storage migration', async () => {
  for (const name of ['Read in Streamio', 'Read in Sahlio', 'Read in Sahilo']) {
    const f = await fixture('#/sources');
    f.pending('/manga/api/reader/status').answer({ available: true, name }); await flush();
    assert.match(f.nodes.view.textContent, /Sahilo library/);
    assert.doesNotMatch(f.nodes.view.textContent, /Sahlio library|Streamio library/);
  }
});

test('private panel label persists its exact chapter/page/offset and reopens across chapter navigation', async () => {
  const storage = new Map();
  const f = await fixture('#/read/book-1?page=2&series=series-1', false, { storage, position: { track: () => ({ start() {}, cleanup() {} }) } });
  f.pending('/manga/api/reader/books/book-1').answer({ ...book, seriesId: 'series-1', position: { offset: .65, mode: 'paged', direction: 'ltr', fit: 'width' } }); await flush();
  f.nodes.view.querySelector('img').dispatch('load');
  const input = find(f.nodes.view, value => value.attrs['aria-label'] === 'Private note or panel label'); input.value = 'Red umbrella';
  find(f.nodes.view, value => value.className === 'private-panel-form').dispatch('submit');
  const saved = find(f.nodes.view, value => value.tag === 'a' && value.textContent.includes('Red umbrella'));
  assert.match(saved.attrs.href, /book-1\?page=2&series=series-1&noteOffset=0.65$/);
  const next = await fixture('#/read/book-2?series=series-1', false, { storage });
  next.pending('/manga/api/reader/books/book-2').answer({ ...book, id: 'book-2', seriesId: 'series-1' }); await flush();
  assert.match(find(next.nodes.view, value => value.tag === 'a' && value.textContent.includes('Red umbrella')).attrs.href, /book-1\?page=2/);
});
test('manga shows single pages by default and explicitly declared pairs advance past both pages', async () => {
  const single = await fixture('#/read/book-1?page=2'); single.pending('/manga/api/reader/books/book-1').answer(book); await flush();
  assert.equal(find(single.nodes.view, value => value.className === 'reader-spread'), undefined);
  const spread = await fixture('#/read/book-1?page=2'); spread.pending('/manga/api/reader/books/book-1').answer({ ...book, spreads: [[2, 3]] }); await flush();
  const surface = find(spread.nodes.view, value => value.className === 'reader-spread'); assert.ok(surface);
  assert.equal(surface.children.length, 2); assert.match(surface.children[0].src, /pages\/2\?/); assert.match(surface.children[1].src, /pages\/3\?/);
  byText(spread.nodes.view, 'Next page').dispatch('click'); assert.match(spread.window.location.hash, /page=4/);
});
