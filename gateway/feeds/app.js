'use strict';
const el = (id) => document.getElementById(id);
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const safeLink = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? escape(url.href) : '#';
  } catch {
    return '#';
  }
};
const date = (value) => {
  const d = new Date(value);
  return value && Number.isFinite(d.getTime())
    ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : 'Date unavailable';
};
let feeds = [],
  owner = false,
  selectedTab = 'news',
  newsSequence = 0,
  downloadsSequence = 0;
let torboxQueue = Promise.resolve(),
  downloadsFlight;
function api(path, options = {}) {
  if (!path.startsWith('torbox')) return request(path, options);
  const next = torboxQueue.then(() => request(path, options));
  torboxQueue = next.catch(() => {});
  return next;
}
async function request(path, options = {}) {
  const response = await fetch(`api/${path}`, {
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(options.method ? { 'Content-Type': 'application/json' } : {}),
    },
    ...options,
  });
  if (response.status === 401 || response.redirected)
    throw new Error('Your session has ended. Sign in again from Account.');
  let value;
  try {
    value = await response.json();
  } catch {
    throw new Error('The service returned an unexpected response. Please try again.');
  }
  if (!response.ok) throw new Error(value.error || 'The request could not be completed.');
  return value;
}
function message(text) {
  el('page-error').textContent = text;
  el('page-error').hidden = !text;
}
function switchTab(name) {
  if (name === 'downloads' && !owner) return;
  selectedTab = name;
  for (const tab of ['news', 'downloads']) {
    const active = tab === name;
    el(`${tab}-tab`).setAttribute('aria-selected', String(active));
    el(`${tab}-tab`).tabIndex = active ? 0 : -1;
    el(`${tab}-panel`).hidden = !active;
  }
  message('');
  if (name === 'downloads') loadDownloads();
}
async function loadNews() {
  const seq = ++newsSequence;
  el('news-refresh').disabled = true;
  el('news-status').textContent = 'Checking publisher feeds…';
  el('news-list').setAttribute('aria-busy', 'true');
  try {
    const category = el('category').value;
    const result = await api(`news${category ? `?category=${encodeURIComponent(category)}` : ''}`);
    if (seq !== newsSequence) return;
    const names = new Map(result.feeds.map((f) => [f.id, f.name]));
    el('news-list').innerHTML =
      result.items
        .map(
          (item) =>
            `<article class="news-card"><div class="card-top"><span class="tag">${escape(item.category)}</span><time>${escape(date(item.publishedAt))}</time></div><h2><a href="${safeLink(item.link)}" target="_blank" rel="noopener noreferrer">${escape(item.title)}</a></h2><p>${escape(item.summary)}</p><a class="read-link" href="${safeLink(item.link)}" target="_blank" rel="noopener noreferrer">Read at ${escape(names.get(item.feedId) || 'publisher')} ↗</a></article>`,
        )
        .join('') ||
      '<p class="empty">No updates were returned for this category. Try another category or check again later.</p>';
    el('news-errors').innerHTML = result.errors
      .map(
        (error) =>
          `<p class="notice">${escape(names.get(error.feedId) || 'A publisher')}: ${escape(error.message)}</p>`,
      )
      .join('');
    el('news-status').textContent =
      `${result.items.length} updates · Checked ${date(result.checkedAt)} · Links open at the publisher`;
    el('news-sources').innerHTML = result.feeds
      .map(
        (feed) =>
          `<li><a href="${safeLink(feed.url)}" target="_blank" rel="noopener noreferrer">${escape(feed.name)}</a></li>`,
      )
      .join('');
  } catch (error) {
    if (seq !== newsSequence) return;
    el('news-list').innerHTML = '';
    el('news-status').textContent = error.message;
  } finally {
    if (seq === newsSequence) {
      el('news-refresh').disabled = false;
      el('news-list').removeAttribute('aria-busy');
    }
  }
}
function feedCard(feed) {
  return `<article class="feed-card" data-feed="${escape(feed.id)}"><div class="feed-heading"><div><h3>${escape(feed.name || 'Unnamed feed')}</h3><div class="feed-meta">${escape(({ torrent: 'Source', usenet: 'Usenet', webdl: 'Web download' })[feed.type] || feed.type)} · ${escape(feed.status)} · Every ${escape(feed.intervalMinutes ?? '—')} minutes</div></div><span class="tag">${feed.reviewOnly ? 'Downloads held' : feed.status === 'paused' ? 'Feed paused' : 'Automatic downloads enabled'}</span></div><p class="muted">${feed.filterMode === 'title' ? `Title contains: ${escape(feed.titleFilter)}` : feed.filterMode === 'custom' ? 'Existing custom filter retained. Set a title below only if you want to replace it.' : 'Choose a title below to enable matching downloads.'}</p><div class="actions"><button class="button" data-items="${escape(feed.id)}">View items</button><button class="button" data-control="${feed.status === 'paused' ? 'resume' : 'pause'}" data-id="${escape(feed.id)}">${feed.status === 'paused' ? 'Resume feed' : 'Pause feed'}</button><button class="button" data-control="refresh" data-id="${escape(feed.id)}">Check feed now</button>${!feed.reviewOnly ? `<button class="button" data-control="hold" data-id="${escape(feed.id)}">Hold downloads</button>` : ''}</div><details><summary>Title filter & automatic downloads</summary><form class="form-grid edit-form" data-id="${escape(feed.id)}"><label>Title contains<input name="titleFilter" maxlength="100" value="${escape(feed.titleFilter || '')}" placeholder="A specific title to follow"></label><label class="check"><input name="autoDownload" type="checkbox" ${feed.autoDownload ? 'checked' : ''}>Automatically download matches</label><p class="form-note">Saving replaces this feed's download filter. Existing downloaded files stay in provider.</p><button class="button primary" type="submit">Save download filter</button></form></details></article>`;
}
function loadDownloads() {
  if (!downloadsFlight)
    downloadsFlight = readDownloads().finally(() => {
      downloadsFlight = undefined;
    });
  return downloadsFlight;
}
async function readDownloads() {
  const seq = ++downloadsSequence;
  el('downloads-refresh').disabled = true;
  el('downloads-status').textContent = 'Checking your provider account…';
  try {
    const result = await api('torbox');
    if (seq !== downloadsSequence) return;
    feeds = result.feeds || [];
    const available = result.connected && result.rssAvailable;
    el('add-feed').hidden = !available;
    el('downloads-list').innerHTML = available
      ? feeds.map(feedCard).join('') ||
        '<p class="empty">No download feeds yet. Add a feed below to get started.</p>'
      : '';
    el('downloads-status').textContent = !result.connected
      ? 'No provider connection is configured for this account. Connect it through the existing provider setup.'
      : !result.rssAvailable
        ? 'provider RSS requires the Pro plan. Your existing plan has not been changed.'
        : `provider ${result.plan} · ${feeds.length} feeds · Automatic downloads follow each feed’s filter.`;
    return true;
  } catch (error) {
    if (seq === downloadsSequence) {
      el('downloads-status').textContent = error.message;
      el('downloads-list').innerHTML = '';
      el('add-feed').hidden = true;
    }
    return false;
  } finally {
    if (seq === downloadsSequence) el('downloads-refresh').disabled = false;
  }
}
async function mutate(path, body, button) {
  if (button.disabled) return false;
  button.disabled = true;
  message('');
  try {
    await api(path, { method: 'POST', body: JSON.stringify(body) });
    if (!(await loadDownloads())) {
      message(
        'provider accepted the change, but the updated status could not be loaded. Refresh feeds before making another change.',
      );
      return false;
    }
    return true;
  } catch (error) {
    message(error.message);
    return false;
  } finally {
    button.disabled = false;
  }
}
el('news-tab').addEventListener('click', () => switchTab('news'));
el('downloads-tab').addEventListener('click', () => switchTab('downloads'));
document.querySelector('.tabs').addEventListener('keydown', (event) => {
  if (
    owner &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
  ) {
    event.preventDefault();
    switchTab(
      event.key === 'Home'
        ? 'news'
        : event.key === 'End'
          ? 'downloads'
          : selectedTab === 'news'
            ? 'downloads'
            : 'news',
    );
    el(`${selectedTab}-tab`).focus();
  }
});
el('category').addEventListener('change', loadNews);
el('news-refresh').addEventListener('click', loadNews);
el('downloads-refresh').addEventListener('click', loadDownloads);
el('add-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget,
    data = new FormData(form),
    autoDownload = data.has('autoDownload');
  if (autoDownload && String(data.get('titleFilter')).trim().length < 3) {
    message('Enter a specific title of at least three characters before enabling downloads.');
    return;
  }
  const ok = await mutate(
    'torbox',
    {
      name: data.get('name'),
      url: data.get('url'),
      type: data.get('type'),
      titleFilter: data.get('titleFilter'),
      intervalMinutes: Number(data.get('intervalMinutes')),
      autoDownload,
    },
    form.querySelector('button[type=submit]'),
  );
  if (ok) {
    form.reset();
    el('add-feed').open = false;
    el('downloads-status').textContent = 'Feed added. Its download filter is shown below.';
  }
});
el('downloads-list').addEventListener('submit', async (event) => {
  const form = event.target.closest('.edit-form');
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form),
    autoDownload = data.has('autoDownload');
  if (autoDownload && String(data.get('titleFilter')).trim().length < 3) {
    message('Enter a specific title of at least three characters before enabling downloads.');
    return;
  }
  const ok = await mutate(
    `torbox/${encodeURIComponent(form.dataset.id)}/settings`,
    { titleFilter: data.get('titleFilter'), autoDownload },
    form.querySelector('button'),
  );
  if (ok) el('downloads-status').textContent = 'Download filter saved.';
});
el('downloads-list').addEventListener('click', async (event) => {
  const control = event.target.closest('[data-control]');
  if (control) {
    const ok = await mutate(
      `torbox/${encodeURIComponent(control.dataset.id)}/control`,
      { operation: control.dataset.control },
      control,
    );
    if (ok) el('downloads-status').textContent = 'Feed updated.';
    return;
  }
  const button = event.target.closest('[data-items]');
  if (!button || button.disabled) return;
  button.disabled = true;
  message('');
  try {
    const result = await api(`torbox/${encodeURIComponent(button.dataset.items)}/items`);
    const feed = feeds.find((f) => f.id === result.feedId);
    el('feed-items').innerHTML =
      `<section class="items-box"><h3>${escape(feed?.name || 'Feed')} items</h3><p class="muted">${result.truncated ? 'Showing a limited recent selection.' : 'Items reported by provider.'} These statuses do not confirm playback availability.</p>${result.items.map((item) => `<div class="item-row"><span>${escape(item.name)}</span><span class="tag">${escape(item.status)}</span></div>`).join('') || '<p>No items have been reported yet.</p>'}<button class="button" id="close-items">Close items</button></section>`;
    el('feed-items').hidden = false;
    el('close-items').addEventListener('click', () => {
      el('feed-items').hidden = true;
      button.focus();
    });
    el('close-items').focus();
  } catch (error) {
    message(error.message);
  } finally {
    button.disabled = false;
  }
});
(async () => {
  try {
    const session = await api('session');
    owner = session.owner === true;
    el('downloads-tab').hidden = !owner;
    await loadNews();
  } catch (error) {
    message(error.message);
    el('news-status').textContent = 'Unable to load RSS feeds.';
  }
})();
