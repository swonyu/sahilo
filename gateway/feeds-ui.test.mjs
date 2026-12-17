import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('./feeds/app.js', import.meta.url), 'utf8');
const markup = await readFile(new URL('./feeds/index.html', import.meta.url), 'utf8');
const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};
const provider = {
  connected: true,
  rssAvailable: true,
  plan: 'Pro',
  feeds: [
    {
      id: '7',
      name: 'Selected releases',
      type: 'torrent',
      status: 'active',
      intervalMinutes: 60,
      reviewOnly: true,
      autoDownload: false,
      filterMode: 'held',
      titleFilter: 'Sintel',
    },
  ],
};

// This deliberately small DOM records the behavior used by the real script.
// It does not implement a renderer and never evaluates generated HTML.
function element(id, extra = {}) {
  const listeners = new Map();
  const attributes = new Map();
  return {
    id,
    listeners,
    attributes,
    dataset: {},
    value: '',
    hidden: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    tabIndex: 0,
    open: false,
    focused: false,
    resetCount: 0,
    fields: new Map(),
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    focus() {
      this.focused = true;
    },
    reset() {
      this.resetCount++;
    },
    querySelector(selector) {
      assert(['button', 'button[type=submit]'].includes(selector));
      return this.submitButton;
    },
    closest(selector) {
      if (selector === '[data-items]' && Object.hasOwn(this.dataset, 'items')) return this;
      if (selector === '[data-control]' && Object.hasOwn(this.dataset, 'control')) return this;
      if (selector === '.edit-form' && this.className === 'edit-form') return this;
      return null;
    },
    ...extra,
  };
}

async function fixture() {
  const nodes = new Map(
    [...markup.matchAll(/\bid="([^"]+)"/g)].map((match) => [match[1], element(match[1])]),
  );
  nodes.set('close-items', element('close-items'));
  const tabs = element('tabs');
  const form = nodes.get('add-form');
  form.submitButton = element('add-submit');
  form.fields = new Map(
    Object.entries({
      name: 'Chosen feed',
      url: 'https://feeds.example.org/selected.xml',
      type: 'torrent',
      titleFilter: 'Sintel',
      intervalMinutes: '60',
      autoDownload: 'on',
    }),
  );
  const requests = [];
  let activeTorbox = 0;
  let maxActiveTorbox = 0;
  const context = vm.createContext({
    URL,
    document: {
      getElementById(id) {
        assert(nodes.has(id), `Unexpected DOM lookup: ${id}`);
        return nodes.get(id);
      },
      querySelector(selector) {
        assert.equal(selector, '.tabs');
        return tabs;
      },
    },
    FormData: class {
      constructor(current) {
        this.values = new Map(current.fields);
      }
      get(key) {
        return this.values.get(key) ?? null;
      }
      has(key) {
        return this.values.has(key);
      }
    },
    // No host fetch, require, process, sockets, browser or timers are exposed.
    fetch(url, options) {
      assert.match(url, /^api\/(?:session|news(?:\?|$)|torbox(?:\/|$))/);
      if (url.startsWith('api/torbox')) {
        activeTorbox++;
        maxActiveTorbox = Math.max(maxActiveTorbox, activeTorbox);
      }
      return new Promise((resolve) => {
        requests.push({
          url,
          options,
          settled: false,
          answer(data, status = 200) {
            assert.equal(this.settled, false);
            this.settled = true;
            if (url.startsWith('api/torbox')) activeTorbox--;
            resolve({
              status,
              ok: status >= 200 && status < 300,
              redirected: false,
              json: async () => structuredClone(data),
            });
          },
        });
      });
    },
  });
  vm.runInContext(source, context, { filename: 'feeds/app.js', timeout: 1000 });
  const pending = (url) => {
    const request = requests.find((request) => request.url === url && !request.settled);
    assert(request, `No pending fixture response for ${url}`);
    return request;
  };
  const dispatch = (target, type, additions = {}) => {
    const event = {
      target,
      currentTarget: target,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...additions,
    };
    const completion = Promise.all(
      (target.listeners.get(type) || []).map((listener) => listener(event)),
    );
    return { event, completion };
  };
  pending('api/session').answer({ owner: true });
  await flush();
  pending('api/news').answer({
    feeds: [],
    items: [],
    errors: [],
    checkedAt: '2026-11-02T12:00:00Z',
  });
  await flush();
  return {
    nodes,
    tabs,
    requests,
    pending,
    dispatch,
    get maxActiveTorbox() {
      return maxActiveTorbox;
    },
    async downloads() {
      dispatch(nodes.get('downloads-tab'), 'click');
      await flush();
      pending('api/torbox').answer(provider);
      await flush();
    },
  };
}

test('repeated download-tab and refresh events coalesce into one in-flight request', async () => {
  const f = await fixture();
  f.dispatch(f.nodes.get('downloads-tab'), 'click');
  f.dispatch(f.nodes.get('downloads-tab'), 'click');
  const refresh = f.dispatch(f.nodes.get('downloads-refresh'), 'click');
  await flush();
  assert.equal(f.requests.filter((request) => request.url === 'api/torbox').length, 1);
  assert.equal(f.nodes.get('downloads-refresh').disabled, true);
  f.pending('api/torbox').answer(provider);
  await refresh.completion;
  await flush();
  assert.match(f.nodes.get('downloads-list').innerHTML, /Selected releases/);
  assert.equal(f.nodes.get('downloads-refresh').disabled, false);
  assert.equal(f.maxActiveTorbox, 1);
  const next = f.dispatch(f.nodes.get('downloads-refresh'), 'click');
  await flush();
  assert.equal(f.requests.filter((request) => request.url === 'api/torbox').length, 2);
  f.pending('api/torbox').answer(provider);
  await next.completion;
});

test('actual form submission serializes behind item reads and sends typed JSON once', async () => {
  const f = await fixture();
  await f.downloads();
  const itemsButton = element('items', { dataset: { items: '7' } });
  const items = f.dispatch(f.nodes.get('downloads-list'), 'click', { target: itemsButton });
  await flush();
  const form = f.nodes.get('add-form');
  const submit = f.dispatch(form, 'submit');
  await flush();
  assert.equal(f.requests.filter((request) => request.options.method === 'POST').length, 0);
  assert.equal(form.submitButton.disabled, true);
  f.pending('api/torbox/7/items').answer({ feedId: '7', truncated: false, items: [] });
  await items.completion;
  await flush();
  const post = f.pending('api/torbox');
  assert.equal(post.options.method, 'POST');
  assert.equal(post.options.cache, 'no-store');
  assert.equal(post.options.headers.Accept, 'application/json');
  assert.equal(post.options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(post.options.body), {
    name: 'Chosen feed',
    url: 'https://feeds.example.org/selected.xml',
    type: 'torrent',
    titleFilter: 'Sintel',
    intervalMinutes: 60,
    autoDownload: true,
  });
  post.answer({ ok: true });
  await flush();
  f.pending('api/torbox').answer(provider);
  await submit.completion;
  assert.equal(f.requests.filter((request) => request.options.method === 'POST').length, 1);
  assert.equal(f.maxActiveTorbox, 1);
  assert.equal(form.resetCount, 1);
  assert.equal(form.submitButton.disabled, false);
  assert.equal(
    f.nodes.get('downloads-status').textContent,
    'Feed added. Its download filter is shown below.',
  );
});

test('accepted add with failed refresh preserves the form and reports uncertain updated status', async () => {
  const f = await fixture();
  await f.downloads();
  const form = f.nodes.get('add-form');
  f.nodes.get('add-feed').open = true;
  const submit = f.dispatch(form, 'submit');
  await flush();
  f.pending('api/torbox').answer({ ok: true });
  await flush();
  f.pending('api/torbox').answer({ error: 'Status is temporarily unavailable.' }, 503);
  await submit.completion;
  assert.equal(form.resetCount, 0);
  assert.equal(f.nodes.get('add-feed').open, true);
  assert.equal(form.submitButton.disabled, false);
  assert.match(
    f.nodes.get('page-error').textContent,
    /accepted the change, but the updated status could not be loaded/,
  );
  assert.equal(f.nodes.get('page-error').hidden, false);
  assert.equal(f.nodes.get('downloads-status').textContent, 'Status is temporarily unavailable.');
  assert.doesNotMatch(f.nodes.get('downloads-status').textContent, /Feed added|saved|updated/);
  assert.equal(f.requests.filter((request) => request.options.method === 'POST').length, 1);
});

test('refresh queued during a control mutation is shared and failure never reports Feed updated', async () => {
  const f = await fixture();
  await f.downloads();
  const button = element('pause', { dataset: { id: '7', control: 'pause' } });
  const mutation = f.dispatch(f.nodes.get('downloads-list'), 'click', { target: button });
  await flush();
  const refresh = f.dispatch(f.nodes.get('downloads-refresh'), 'click');
  f.dispatch(f.nodes.get('downloads-tab'), 'click');
  await flush();
  assert.equal(f.requests.filter((request) => request.url === 'api/torbox').length, 1);
  f.pending('api/torbox/7/control').answer({ ok: true });
  await flush();
  assert.equal(f.requests.filter((request) => request.url === 'api/torbox').length, 2);
  f.pending('api/torbox').answer({ error: 'Try loading status again.' }, 503);
  await Promise.all([mutation.completion, refresh.completion]);
  assert.equal(f.maxActiveTorbox, 1);
  assert.equal(button.disabled, false);
  assert.equal(f.nodes.get('downloads-status').textContent, 'Try loading status again.');
  assert.match(f.nodes.get('page-error').textContent, /Refresh feeds before making another change/);
});

test('Ctrl+Home does not switch tabs or prevent the browser shortcut; unmodified Home still works', async () => {
  const f = await fixture();
  await f.downloads();
  assert.equal(f.nodes.get('downloads-tab').getAttribute('aria-selected'), 'true');
  const shortcut = f.dispatch(f.tabs, 'keydown', { key: 'Home', ctrlKey: true });
  await shortcut.completion;
  assert.equal(shortcut.event.defaultPrevented, false);
  assert.equal(f.nodes.get('downloads-tab').getAttribute('aria-selected'), 'true');
  assert.equal(f.nodes.get('news-tab').focused, false);
  const normal = f.dispatch(f.tabs, 'keydown', { key: 'Home' });
  await normal.completion;
  assert.equal(normal.event.defaultPrevented, true);
  assert.equal(f.nodes.get('news-tab').getAttribute('aria-selected'), 'true');
  assert.equal(f.nodes.get('news-tab').focused, true);
});
