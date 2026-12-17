'use strict';
// Streamio Manga. Builds every element with textContent/attributes only: provider text is never parsed as HTML.
(() => {
  const view = document.getElementById('view');
  const status = document.getElementById('status');
  const form = document.getElementById('search-form');
  const queryInput = document.getElementById('q');
  const genreSelect = document.getElementById('genre');
  const sourceSelect = document.getElementById('source');
  const sortSelect = document.getElementById('sort');
  const kindSelect = document.getElementById('kind');
  const publicationSelect = document.getElementById('publication-status');
  const defaultSource = document.getElementById('default-source');
  const saveDefaults = document.getElementById('save-defaults');
  const resetDefaults = document.getElementById('reset-defaults');
  const preferenceStatus = document.getElementById('preferences-status');
  const sourceInfo = document.getElementById('source-info');
  const optionsPanel = document.getElementById('search-options');
  const filterLabel = document.getElementById('filter-label');
  const intro = document.getElementById('intro');
  let preferences = { defaultSource: '', sources: {} };
  let selectedSource = '';
  let initialized = false;
  let accessStopped = null;
  let accountId = null;
  const embed = window.streamioMangaEmbed;
  let savingDefaults = false;
  let controlRevision = 0;
  const cardTemplate = document.getElementById('card');
  let session = { owner: false };
  let route = 0; // Responses for an older route are discarded.
  let controller = null;
  let readerKeyboard = null;
  let activeWebtoon = null;
  let activePosition = null;
  let previewCleanup = null;
  const readingPace = new Map();
  const readerSettings = { direction: 'ltr', fit: 'width', series: null, mode: 'paged', theme: 'dark', width: 'comfortable', brightness: '100', tap: 'off' };
  // Interface language is fixed; reading direction and multilingual content remain independent.
  if (document.documentElement) {
    document.documentElement.lang = 'en';
    document.documentElement.dir = 'ltr';
  }

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) if (child) node.append(child);
    return node;
  };
  const say = (message) => {
    status.textContent = message || '';
  };

  function stopAccess(code, message) {
    if (!accessStopped) {
      accessStopped = Object.assign(new Error(message), { code });
      initialized = false;
      route++;
      controller?.abort();
      readerKeyboard = null;
      activeWebtoon?.cleanup(); activeWebtoon = null;
      activePosition?.cleanup(); activePosition = null;
      previewCleanup?.(); previewCleanup = null;
      downloadStore = null;
      for (const url of downloadURLs) URL.revokeObjectURL(url); downloadURLs.clear();
      coverObserver?.disconnect(); coverObserver = null;
      if (coverTimer) window.clearTimeout(coverTimer); coverTimer = null; pendingCovers.clear();
      view.replaceChildren();
      view.removeAttribute('aria-busy');
      say(message);
      if (embed) embed.command(code === 'account_changed' ? 'account-changed' : 'auth-required');
      else if (code === 'auth_required') window.location.assign('/login');
    }
    return accessStopped;
  }
  async function api(path, options = {}) {
    if (accessStopped) throw accessStopped;
    const response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        ...(options.headers || {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        Accept: 'application/json',
        ...(accountId ? { 'X-Streamio-Account': accountId } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (accessStopped) throw accessStopped;
    if (response.status === 401)
      throw stopAccess('auth_required', 'Your sign-in expired.');
    let body = {};
    try {
      body = await response.json();
    } catch {
      body = {};
    }
    if (accessStopped) throw accessStopped;
    if (response.status === 409 && body.code === 'account_changed')
      throw stopAccess('account_changed', 'Your signed-in account changed. Reopen Manga.');
    if (!response.ok)
      throw Object.assign(new Error(body.error || 'Something went wrong. Try again shortly.'), {
        status: response.status, code: body.code,
      });
    return body;
  }

  const coverResults = new Map();
  const pendingCovers = new Map();
  let coverTimer = null;
  let coverBusy = false;
  let coverObserver = null;
  const safeCover = value => typeof value === 'string' && (/^https:\/\/covers\.openlibrary\.org\/b\/id\/[1-9][0-9]*-M\.jpg\?default=false$/.test(value) || /^https:\/\/cdn\.mangaupdates\.com\/image\/(?:thumb\/)?i[1-9][0-9]*\.(?:jpg|jpeg|png|webp|gif)$/.test(value));
  function coverPlaceholder(item, message = 'Cover unavailable') {
    let hash = 0;
    for (const character of String(item.title || '').normalize('NFKC').toLowerCase().trim()) hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
    return el('span', { class: `cover-placeholder cover-illustration-${hash % 3}`, 'aria-hidden': 'true' },
      el('span', { text: item.title }), el('small', { text: message }), el('small', { text: 'Illustrated placeholder' }));
  }
  async function flushCovers(token) {
    coverTimer = null;
    if (token !== route || !pendingCovers.size) return;
    coverBusy = true;
    const batch = [...pendingCovers.entries()].slice(0, 8);
    for (const [id] of batch) pendingCovers.delete(id);
    try {
      const result = await api(`/manga/api/covers?${new URLSearchParams({ ids: batch.map(([id]) => id).join(',') })}`, { signal: controller.signal });
      if (token !== route) return;
      for (const [id, targets] of batch) {
        const cover = safeCover(result.covers?.[id]?.url) ? result.covers[id] : null;
        coverResults.set(id, cover);
        while (coverResults.size > 2000) coverResults.delete(coverResults.keys().next().value);
        for (const apply of targets) apply(cover);
      }
    } catch (error) {
      if (token === route && error.name !== 'AbortError') for (const [, targets] of batch) for (const apply of targets) apply(null);
    } finally {
      if (token === route) {
        coverBusy = false;
        if (pendingCovers.size) coverTimer = window.setTimeout(() => flushCovers(token), 80);
      }
    }
  }
  function mountCover(container, item, detail = false, caption = null, forceFallback = false) {
    const token = route;
    const placeholder = coverPlaceholder(item);
    container.replaceChildren(placeholder);
    container.setAttribute('title', 'Illustrated placeholder — not an edition cover');
    if (caption) { caption.textContent = 'Looking for a verified cover…'; caption.removeAttribute('href'); }
    const apply = cover => {
      if (token !== route) return;
      if (!cover || !safeCover(cover.url)) {if(caption)caption.textContent='Illustrated placeholder · no verified cover available';return;}
      const img = el('img', { alt: detail ? `Edition cover of ${item.title}` : '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
      img.addEventListener('error', () => { if (token !== route) return; if (!forceFallback && cover.url.startsWith('https://cdn.mangaupdates.com/')) {mountCover(container, item, detail, caption, true);return;} container.replaceChildren(coverPlaceholder(item)); container.setAttribute('title', 'Illustrated placeholder — not an edition cover'); if(caption){caption.textContent='Cover unavailable · illustrated placeholder';caption.removeAttribute('href');} });
      img.addEventListener('load', () => { if (token === route) placeholder.hidden = true; });
      // Keep the fallback until the image actually loads, with no layout shift.
      img.style.position = 'absolute'; img.style.inset = '0';
      img.src = cover.url;
      container.append(img);
      container.setAttribute('title', cover.attribution || 'Edition cover from Open Library');
      if (caption) {caption.textContent=cover.attribution || 'Edition cover from Open Library'; const source=allowedUrl(cover.sourceUrl || item.sourceUrl);if(source)caption.setAttribute('href',source);}
    };
    if (!forceFallback && safeCover(item.cover)) { apply({ url: item.cover, attribution: 'Cover supplied by MangaUpdates' }); return; }
    if (coverResults.has(item.id)) { apply(coverResults.get(item.id)); return; }
    // Native lazy visibility avoids looking up all off-screen carousel cards.
    if (typeof window.IntersectionObserver !== 'function') return;
    const enqueue = () => {
      if (token !== route) return;
      const targets = pendingCovers.get(item.id) || []; targets.push(apply); pendingCovers.set(item.id, targets);
      if (!coverTimer && !coverBusy) coverTimer = window.setTimeout(() => flushCovers(token), 60);
    };
    if (!coverObserver) coverObserver = new window.IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) { coverObserver.unobserve(entry.target); entry.target._loadCover?.(); }
    }, { rootMargin: '80px' });
    container._loadCover = enqueue;
    coverObserver.observe(container);
  }
  const aliasNotice = (result, query) => result.aliasSearch?.searchTitle && result.aliasSearch.origin === 'reviewed-arabic-alias'
    ? el('p', { class: 'muted', text: `Searched “${query}” using the reviewed Arabic title alias “${result.aliasSearch.searchTitle}”. Individual results identify verified alias matches.` })
    : null;

  const kindLine = (item) =>
    [item.kind, item.year, item.status && item.status.replace(/_/g, ' ').toLowerCase()]
      .filter(Boolean)
      .join(' · ');

  function card(item, extra) {
    const node = cardTemplate.content.firstElementChild.cloneNode(true);
    const link = node.querySelector('a');
    link.href = `#/title/${item.id}`;
    link.setAttribute('aria-label', `${item.title}${item.year ? `, ${item.year}` : ''}`);
    mountCover(node.querySelector('.cover'), item);
    node.querySelector('.card-title').textContent = item.title;
    node.querySelector('.card-meta').textContent = extra || kindLine(item);
    node.append(el('a', { class: 'card-read button', href: `#/title/${item.id}?read=1`, text: 'Find chapters', 'aria-label': `Find chapters for ${item.title}` }));
    return node;
  }

  const grid = (items, extra) =>
    el(
      'ul',
      { class: 'grid' },
      items.map((item) => card(item, extra && extra(item))),
    );
  const row = (title, items, sort) =>
    el('section', { class: 'shelf', 'aria-label': title },
      el('div', { class: 'shelf-heading' }, el('h2', { text: title }),
        el('a', { href: searchHash(selectedSource, { ...defaultsFor(selectedSource), query: '', genre: '', kind: '', status: '', sort }), text: 'View all →', 'aria-label': `View all ${title.toLowerCase()}` })),
      el('ul', { class: 'row' }, items.map(item => card(item))));

  function setTab(name) {
    for (const link of document.querySelectorAll('.tabs a')) {
      if (link.dataset.tab === name) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function start() {
    previewCleanup?.(); previewCleanup = null;
    activeWebtoon?.cleanup(); activeWebtoon = null;
    activePosition?.cleanup(); activePosition = null;
    controller?.abort();
    for (const url of downloadURLs) URL.revokeObjectURL(url); downloadURLs.clear();
    readerKeyboard = null;
    view.removeAttribute('data-reader');
    coverObserver?.disconnect(); coverObserver = null;
    if (coverTimer) window.clearTimeout(coverTimer); coverTimer = null; coverBusy = false; pendingCovers.clear();
    controller = new AbortController();
    const token = ++route;
    view.replaceChildren(el('p', { class: 'loading', text: 'Loading…' }));
    view.setAttribute('aria-busy', 'true');
    return { token, signal: controller.signal, current: () => token === route };
  }
  function show(token, ...nodes) {
    if (token !== route) return false;
    view.replaceChildren(...nodes.flat(Infinity).filter((node) => node !== null && node !== undefined && node !== false));
    view.removeAttribute('aria-busy');
    return true;
  }
  function showError(token, error, retry) {
    if (accessStopped || error.name === 'AbortError' || token !== route) return;
    show(
      token,
      el(
        'div',
        { class: 'notice' },
        el('p', { text: error.message }),
        retry
          ? el('button', { class: 'button', type: 'button', text: 'Try again', onclick: retry })
          : null,
      ),
    );
    say(error.message);
  }

  const providerFor = (id) => (session.providers || []).find((provider) => provider.id === id);
  const allowedUrl = (value) => typeof value === 'string' && /^https:\/\//i.test(value) ? value : null;
  const startingSource = () => providerFor(preferences.defaultSource)?.id || session.providers?.[0]?.id || '';
  const filterFields = [
    ['genre', genreSelect, 'genres', 'All genres'],
    ['sort', sortSelect, 'sorts', 'Default order'],
    ['kind', kindSelect, 'kinds', 'All types'],
    ['status', publicationSelect, 'statuses', 'All statuses'],
  ];
  function normalizeDefaults(source, value = {}) {
    const provider = providerFor(source);
    const base = provider?.defaults || {};
    const result = { query: String(value.query ?? base.query ?? '').slice(0, 100) };
    for (const [key, , list] of filterFields) {
      const options = (provider?.filters?.[list] || []).map((entry) => typeof entry === 'string' ? entry : entry.value);
      const candidate = value[key] ?? base[key] ?? '';
      result[key] = options.includes(candidate) || (candidate === '' && key !== 'sort') ? candidate : (options.includes(base[key]) ? base[key] : options[0] || '');
    }
    return result;
  }
  const defaultsFor = (source) => normalizeDefaults(source, preferences.sources?.[source]);
  function renderControls(source, values) {
    const provider = providerFor(source);
    selectedSource = source;
    controlRevision++;
    sourceSelect.value = source;
    queryInput.value = values.query;
    for (const [key, select, list, emptyLabel] of filterFields) {
      const options = provider?.filters?.[list] || [];
      select.replaceChildren(
        ...((key === 'sort' && options.length) || options.some((entry) => (typeof entry === 'string' ? entry : entry.value) === '') ? [] : [el('option', { value: '', text: emptyLabel })]),
        ...options.map((entry) => el('option', { value: typeof entry === 'string' ? entry : entry.value, text: typeof entry === 'string' ? entry : entry.label })),
      );
      select.value = values[key];
      select.disabled = !options.length;
    }
    defaultSource.checked = source === startingSource();
    updateFilterLabel();
    sourceInfo.replaceChildren(
      'Catalogue: ',
      allowedUrl(provider?.home) ? el('a', { href: provider.home, target: '_blank', rel: 'noopener noreferrer', text: provider.name }) : provider?.name || 'Unavailable',
      '. ',
      provider?.readerAllowed ? 'Reading is available only where this source authorizes it.' : 'Metadata discovery only; reading rights are separate.',
      ...(allowedUrl(provider?.terms) ? [el('a', { href: provider.terms, target: '_blank', rel: 'noopener noreferrer', text: ' Source terms' })] : []),
    );
  }
  function updateFilterLabel() {
    if (!filterLabel) return;
    const count = [genreSelect.value, kindSelect.value, publicationSelect.value, sortSelect.value !== 'auto' ? sortSelect.value : ''].filter(Boolean).length;
    filterLabel.textContent = count ? `Filters & source · ${count} active` : 'Filters & source';
  }
  function sourceFrom(params) {
    const source = params.get('source') || startingSource();
    if (providerFor(source)) return source;
    setTab('');
    const { token } = start();
    showError(token, new Error('This catalogue source is unavailable. Choose an available source above.'));
    return null;
  }
  function searchValues(source, params) {
    const values = { ...defaultsFor(source) };
    for (const key of ['query', 'genre', 'sort', 'kind', 'status']) {
      const urlKey = key === 'query' ? 'q' : key;
      if (params.has(urlKey)) values[key] = params.get(urlKey);
    }
    return normalizeDefaults(source, values);
  }
  const currentValues = () => normalizeDefaults(selectedSource, { query: queryInput.value.trim(), genre: genreSelect.value, sort: sortSelect.value, kind: kindSelect.value, status: publicationSelect.value });
  function searchHash(source, values) {
    // Empty values are intentional overrides, so a saved query never reappears after it is cleared.
    return `#/search?${new URLSearchParams({ source, q: values.query, genre: values.genre, sort: values.sort, kind: values.kind, status: values.status })}`;
  }
  function navigate(hash) {
    if (accessStopped) return;
    if (embed) { embed.navigate(hash.replace(/^#/, '')); return; }
    if (window.location.hash === hash) router();
    else window.location.hash = hash;
  }
  function genreHash(source, genre) {
    return searchHash(source, { ...defaultsFor(source), query: '', genre });
  }
  async function persistDefaults(reset = false) {
    if (savingDefaults || !providerFor(selectedSource)) return;
    const source = selectedSource;
    const token = route;
    const revision = controlRevision;
    const defaults = reset ? normalizeDefaults(source, providerFor(source).defaults) : currentValues();
    savingDefaults = true;
    saveDefaults.disabled = resetDefaults.disabled = true;
    preferenceStatus.textContent = 'Saving…';
    try {
      const updated = await api('/manga/api/preferences', { method: 'POST', body: { source, defaults, makeDefault: !reset && defaultSource.checked } });
      preferences = updated;
      if (token !== route || source !== selectedSource) return;
      if (revision !== controlRevision) {
        preferenceStatus.textContent = reset ? 'Original defaults restored. Your newer form edits have been kept.' : 'Defaults saved. Newer form edits were not included.';
        return;
      }
      if (reset) renderControls(source, defaultsFor(source));
      preferenceStatus.textContent = reset ? `Original defaults restored for ${providerFor(source).name}.` : `Defaults saved for ${providerFor(source).name}.`;
    } catch (error) {
      if (token === route && source === selectedSource)
        preferenceStatus.textContent = `Defaults were not saved. ${error.message}`;
    } finally {
      savingDefaults = false;
      saveDefaults.disabled = resetDefaults.disabled = false;
    }
  }

  async function discover(params = new URLSearchParams()) {
    setTab('discover');
    const source = sourceFrom(params);
    if (!source) return;
    renderControls(source, defaultsFor(source));
    const { token, signal } = start();
    const reading = continueShelf(token, signal);
    show(token, reading, el('p',{class:'loading',text:'Loading catalogue…'}));
    try {
      const home = await api(`/manga/api/home?${new URLSearchParams({ source })}`, { signal });
      if (token !== route) return;
      show(
        token,
        reading,
        home.stale ? el('p', { class: 'notice', text: 'Showing recently saved results: the catalogue is not responding right now.' }) : null,
        row(home.shelfLabels?.trending || 'Trending now', home.trending, 'week_pos'),
        row(home.shelfLabels?.popular || 'Most popular', home.popular, 'rating'),
        row(home.shelfLabels?.newReleases || 'Recently added', home.newReleases, 'date_added'),
        el('section', { class: 'shelf', 'aria-label': 'Genres' },
          el('h2', { text: 'Genres' }),
          el('ul', { class: 'chips' }, (home.genres || []).map((genre) =>
            el('li', {}, el('a', { href: genreHash(source, genre), text: genre })))),
        ),
      );
      say('');
    } catch (error) {
      if (token !== route || accessStopped || error.name === 'AbortError') return;
      show(token, reading, el('div',{class:'notice'},el('p',{text:error.message}),el('button',{type:'button',class:'button',text:'Retry catalogue',onclick:()=>discover(params)})));
    }
  }

  async function search(params) {
    setTab('discover');
    const source = sourceFrom(params);
    if (!source) return;
    const values = searchValues(source, params);
    const { query, genre } = values;
    renderControls(source, values);
    const { token, signal } = start();
    const seen = new Set();
    const list = el('ul', { class: 'grid' });
    const more = el('button', { class: 'button', type: 'button', text: 'Show more' });
    const heading = el('h2', {
      text: query ? `Results for “${query}”${genre ? ` in ${genre}` : ''}` : `${genre ? `${genre} · ` : ''}${providerFor(source).name}`,
    });
    let page = 0;
    let total = 0;
    async function load() {
      if (more.disabled || token !== route) return;
      more.disabled = true;
      more.textContent = 'Loading…';
      try {
        const qs = new URLSearchParams({ source, page: String(page + 1), q: query, genre, sort: values.sort, kind: values.kind, status: values.status });
        const result = await api(`/manga/api/search?${qs}`, { signal });
        if (token !== route) return;
        page = result.page;
        // Popularity can shift between pages; never show the same work twice.
        const fresh = result.items.filter((item) => !seen.has(item.id) && seen.add(item.id));
        total += fresh.length;
        list.append(
          ...fresh.map((item) =>
            card(item, item.matchedOn ? `${kindLine(item)} · ${item.matchedOn}` : null),
          ),
        );
        if (page === 1) {
          if (!total) {
            show(
              token,
              heading,
              aliasNotice(result, query),
              el(
                'div',
                { class: 'notice' },
                el('p', {
                  text: `No catalogue match for “${query || genre}”. The catalogue covers a lot, but not everything.`,
                }),
                query
                  ? el('a', {
                      class: 'button primary',
                      href: `#/requests?title=${encodeURIComponent(query)}`,
                      text: 'Request this title',
                    })
                  : null,
              ),
            );
            say('No results.');
            return;
          }
          show(
            token,
            heading,
            aliasNotice(result, query),
            result.stale
              ? el('p', {
                  class: 'notice',
                  text: 'Showing recently saved results: the catalogue is not responding right now.',
                })
              : null,
            list,
            more,
            query
              ? el(
                  'p',
                  { class: 'muted' },
                  'Not what you wanted? ',
                  el('a', {
                    href: `#/requests?title=${encodeURIComponent(query)}`,
                    text: 'Request a missing title',
                  }),
                )
              : null,
          );
        }
        more.hidden = !result.hasNextPage;
        say(`${total} title${total === 1 ? '' : 's'} shown.`);
      } catch (error) {
        if (page === 0) showError(token, error, () => search(params));
        else if (token === route && error.name !== 'AbortError') say(error.message);
      } finally {
        more.disabled = false;
        more.textContent = 'Show more';
      }
    }
    more.addEventListener('click', load);
    await load();
  }

  function titleReader(item, token, signal, startReading = false) {
    const actions = el('div', { class: 'actions' });
    const note = el('p', { id: 'title-reading-status', class: 'muted', role: 'status' });
    const element = el('section', { class: 'title-reader', dir: 'ltr', 'aria-label': 'Read in Sahilo' }, actions, note);
    const current = () => token === route && !accessStopped && !signal.aborted;
    const normalized = value => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() : '';
    const titles = [item.title, item.titles.english, item.titles.romaji, item.titles.native]
      .filter((value, index, all) => normalized(value) && all.findIndex(other => normalized(other) === normalized(value)) === index);
    const names = new Set(titles.map(normalized));
    const matchesTitle = (series, source) => typeof series?.id === 'string' && readerIdPattern.test(series.id) &&
      sourceFromId(series.id) === source && names.has(normalized(series.title));
    const readingOptions = el('section', { class: 'reading-options', hidden: true, tabindex: '-1', 'aria-label': `Reading options for ${item.title}` });
    element.append(readingOptions);
    const openOptions = () => {
      if (!current()) return;
      readingOptions.hidden = false;
      readingOptions.focus({ preventScroll: true });
      readingOptions.scrollIntoView({ block: 'nearest' });
    };
    if (startReading) readingOptions.hidden = false;
    // Only verified chapters are labelled readable; pending Read retains the user's intent.
    const readAction = (pending = false) => el('button', { type: 'button', class: 'button primary',
      text: pending ? 'Read' : 'Reading options', 'aria-describedby': 'title-reading-status', 'aria-busy': String(pending),
      onclick: () => { if (!current()) return; if (pending) startReading = true; openOptions(); } });
    const search = () => el('a', { class: 'button', href: filesHash(item.title.slice(0, 100)), text: 'Browse reading library' });
    const unavailable = () => {
      actions.replaceChildren(readAction(),
        el('a', { class: 'button', href: '#/publisher', text: 'Find publisher preview' }),
        el('a', { class: 'button', href: `#/requests?title=${encodeURIComponent(item.title)}`, text: 'Request reading source' }));
      note.textContent = 'No matching readable chapter is connected for this title. Check an exact edition ISBN for a publisher preview, where available. Saving a title to your library does not add its chapters.';
      readingOptions.replaceChildren(
        el('h3', { text: `Read ${item.title}` }),
        el('p', { text: 'A chapter source is needed for this title. No full chapters are connected inside Sahilo yet.' }),
        el('div', { class: 'actions' }, search(),
          session.privateReader ? el('a', { class: 'button', href: filesHash(item.title.slice(0, 100), 1, PRIVATE_SOURCE), text: 'Search your private library' }) : null,
          session.publicReadingSources ? el('a', { class: 'button', href: filesHash(item.title.slice(0, 100), 1, PUBLIC_SOURCE), text: 'Search shared public feeds' }) : null,
          el('a', { class: 'button', href: '#/publisher', text: 'Check an exact edition preview' }),
          el('a', { class: 'button', href: `#/requests?title=${encodeURIComponent(item.title)}`, text: 'Request a reading source' })),
        el('p', { class: 'muted', text: 'Publisher previews can be partial. External publisher links open on the publisher site; they do not provide chapters to this reader.' }),
        ...(item.reading || []).filter(source => allowedUrl(source.url)).map(source =>
          el('a', { class: 'button', href: source.url, target: '_blank', rel: 'noopener noreferrer', text: `Open ${source.site || 'official publisher'} ↗` })),
        el('button', { type: 'button', class: 'button', text: 'Check again', onclick: load }));
      if (startReading) openOptions();
    };
    let loading = false;
    async function load() {
      if (loading || !current()) return;
      loading = true;
      element.setAttribute('aria-busy', 'true');
      actions.replaceChildren(readAction(true));
      readingOptions.replaceChildren(el('p', { role: 'status', text: 'Checking connected chapters…' }));
      note.textContent = 'Checking reading availability…';
      try {
        // Try at most four declared titles per source, stopping at an exact match.
        // A missing bundled edition must not hide a connected chapter.
        const sources = readingSources();
        const checks = await Promise.allSettled(sources.map(async ([source, label]) => {
          const suffix = source ? `?${new URLSearchParams({ source })}` : '';
          const status = await api(`/manga/api/reader/status${suffix}`, { signal });
          if (!current() || !status.available) return { source, label, items: [] };
          const items = []; let partial = false;
          for (const title of new Set(titles.map(value => value.slice(0, 100)))) {
            if (!current()) return { source, label, items: [] };
            const result = await api(`/manga/api/reader/series?${new URLSearchParams({ q: title, page: '1', ...(source ? { source } : {}) })}`, { signal });
            if (!Array.isArray(result.items)) throw new Error('Invalid reading library response');
            const candidates = result.items.slice(0, 24);
            items.push(...candidates);
            partial ||= result.hasNextPage || result.items.length > 24 || result.incomplete === true;
            if (candidates.some(series => matchesTitle(series, source))) break;
          }
          return { source, label, items, partial };
        }));
        if (!current()) return;
        const results = checks.filter(check => check.status === 'fulfilled').map(check => check.value);
        if (!results.length) throw new Error('Reading sources are unavailable');
        const failed = checks.flatMap((check, index) => check.status === 'rejected' ? [sources[index][1]] : []);
        const partial = failed.length > 0 || results.some(result => result.partial);
        const matches = [...new Map(results.flatMap(result => result.items
          .filter(series => matchesTitle(series, result.source))
          .map(series => [series.id, { ...series, sourceLabel: result.label }]))).values()];
        if (partial || matches.length > 1) {
          actions.replaceChildren(el('button', { type: 'button', class: 'button primary', text: 'Choose reading edition', onclick: openOptions }));
          note.textContent = partial ? 'Some reading sources could not be checked completely. Choose an edition or retry; your saved place has not changed.'
            : 'Choose the matching edition. Each source and edition keeps its own saved place.';
          readingOptions.replaceChildren(el('h3', { text: `Reading editions for ${item.title}` }), el('p', { text: note.textContent }),
            ...(failed.length ? [el('p', { class: 'muted', text: `Could not check: ${failed.join(', ')}.` })] : []),
            ...(matches.length ? [el('ul', { class: 'source-grid' }, matches.map(series => el('li', {},
              el('strong', { text: series.title, dir: 'auto' }), el('p', { class: 'muted', text: series.sourceLabel }),
              el('a', { class: 'button primary', href: resumeHash(series.id), text: series.hasResume ? 'Continue reading' : 'Read',
                'aria-label': `${series.hasResume ? 'Continue reading' : 'Read'} ${series.title} — ${series.sourceLabel}` }),
              el('a', { class: 'button', href: booksHash(series.id), text: 'View chapters', 'aria-label': `View chapters: ${series.title} — ${series.sourceLabel}` }))))] : []),
            el('div', { class: 'actions' }, sources.map(([source, label]) =>
              el('a', { class: 'button', href: filesHash(item.title.slice(0, 100), 1, source), text: `Search ${label}` }))),
            ...(partial ? [el('button', { type: 'button', class: 'button', text: 'Retry chapter check', onclick: load })] : []));
          if (startReading) openOptions();
          return;
        }
        if (!matches.length) { unavailable(); actions.append(search()); return; }
        const series = matches[0];
        const { book } = await api(`/manga/api/reader/series/${encodeURIComponent(series.id)}/resume`, { signal });
        if (!current()) return;
        if (book === null) {
          note.textContent = `${series.sourceLabel} · We could not open a chapter automatically. View chapters to choose an available chapter.`;
          actions.replaceChildren(readAction(), el('a', { class: 'button primary', href: booksHash(series.id), text: 'View chapters' }));
          readingOptions.replaceChildren(el('p', { text: note.textContent }),
            el('a', { class: 'button primary', href: booksHash(series.id), text: 'View chapters' }),
            el('button', { type: 'button', class: 'button', text: 'Check again', onclick: load }));
          if (startReading) openOptions();
          return;
        }
        if (!book || typeof book.id !== 'string' || !readerIdPattern.test(book.id) || sourceFromId(book.id) !== sourceFromId(series.id) ||
            book.seriesId !== series.id || !Number.isInteger(book.pageCount) || book.pageCount < 1) {
          unavailable(); return;
        }
        const started = book.started || book.page > 1 || book.completed;
        actions.replaceChildren(
          el('a', { class: 'button primary', href: resumeHash(series.id), text: book.resumeConflict ? 'Choose saved place' : started ? 'Continue reading' : 'Read', 'aria-describedby': 'title-reading-status' }),
          el('a', { class: 'button', href: booksHash(series.id), text: 'Chapters' }));
        readingOptions.replaceChildren(el('p', { text: 'Your reading edition is ready.' }),
          el('a', { class: 'button primary', href: resumeHash(series.id), text: started ? 'Continue reading' : 'Open reader' }));
        note.textContent = `${series.sourceLabel} · ` + (book.resumeConflict ? 'Saved places need review before reading. No position is selected automatically.' : started
          ? `Resumes ${book.title} · Page ${book.page} of ${book.pageCount}. Your exact place is saved as you read.`
          : 'Read here in Sahilo. Your chapter and exact place are saved as you read.');
        if (startReading) navigate(resumeHash(series.id));
      } catch (error) {
        if (!current() || error.name === 'AbortError') return;
        actions.replaceChildren(readAction(), el('button', { type: 'button', class: 'button', text: 'Try again', onclick: load }));
        readingOptions.replaceChildren(el('p', { text: 'Reading availability could not be checked. Your saved place has not changed.' }),
          el('button', { type: 'button', class: 'button', text: 'Retry chapter check', onclick: load }));
        if (startReading) openOptions();
        note.textContent = 'Reading availability could not be checked. Try again; your saved place has not changed.';
      } finally {
        loading = false;
        if (current()) element.removeAttribute('aria-busy');
      }
    }
    return { element, load };
  }

  async function title(id, params = new URLSearchParams()) {
    setTab('');
    const { token, signal } = start();
    try {
      const { item, inLibrary, stale } = await api(`/manga/api/title/${encodeURIComponent(id)}`, {
        signal,
      });
      if (token !== route) return;
      const provider = providerFor(item.source || item.provider || (id.startsWith('mu-') ? 'mangaupdates' : 'anilist'));
      const providerName = provider?.name || (id.startsWith('mu-') ? 'MangaUpdates' : 'Catalogue');
      let saved = inLibrary;
      const toggle = el('button', {
        class: 'button',
        type: 'button',
        'aria-pressed': String(saved),
      });
      const label = () => {
        toggle.textContent = saved ? '✓ In your library' : '+ Save title';
        toggle.setAttribute('aria-pressed', String(saved));
      };
      label();
      toggle.addEventListener('click', async () => {
        if (toggle.disabled || token !== route) return;
        toggle.disabled = true;
        try {
          const result = await api('/manga/api/library', {
            method: 'POST',
            body: { id: item.id, action: saved ? 'remove' : 'add' },
          });
          if (token !== route) return;
          saved = result.inLibrary;
          label();
          say(
            saved
              ? `${item.title} added to your library.`
              : `${item.title} removed from your library.`,
          );
        } catch (error) {
          if (token === route) say(error.message);
        } finally {
          toggle.disabled = false;
        }
      });
      const names = [
        ['English', item.titles.english],
        ['Romanized', item.titles.romaji],
        ['Original', item.titles.native],
      ].filter(([, value]) => value && value !== item.title);
      const facts = [
        ['Type', item.kind],
        ['Format', item.format && item.format.replace(/_/g, ' ').toLowerCase()],
        ['Status', item.status && item.status.replace(/_/g, ' ').toLowerCase()],
        ['Started', item.year],
        ['Chapters', item.chapters],
        ['Volumes', item.volumes],
        ['Origin', item.country],
      ].filter(([, value]) => value);
      const reading = item.reading.length
        ? el(
            'ul',
            { class: 'reading' },
            item.reading.map((link) =>
              el(
                'li',
                {},
                el(
                  'a',
                  {
                    class: 'read-link',
                    href: link.url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  },
                  el('strong', { text: link.site }),
                  el('span', { text: link.language }),
                  el('span', { class: 'external', 'aria-hidden': 'true', text: '↗' }),
                ),
              ),
            ),
          )
        : el(
            'div',
            { class: 'notice' },
            el('p', { text: 'No official reading service is listed for this title yet.' }),
            el('a', {
              class: 'button',
              href: `#/requests?title=${encodeURIComponent(item.title)}`,
              text: 'Request a reading source',
            }),
          );
      const cover = el('div', { class: 'cover' });
      const coverCaption = el('a', {class:'cover-caption',target:'_blank',rel:'noopener noreferrer'});
      mountCover(cover, item, true, coverCaption);
      const readingAction = titleReader(item, token, signal, params.get('read') === '1');
      const ok = show(
        token,
        el('a', { class: 'detail-back', href: '#/discover', text: '← Back to catalogue' }),
        el(
          'article',
          { class: 'detail' },
          el(
            'div',
            { class: 'detail-cover' },
            cover,
            coverCaption,
          ),
          el(
            'div',
            { class: 'detail-body' },
            el('p', {
              class: 'eyebrow',
              text: [item.kind, item.country].filter(Boolean).join(' · ').toUpperCase(),
            }),
            el('h2', { class: 'detail-title', text: item.title }),
            readingAction.element,
            el('div', { class: 'actions' }, toggle, el('a', { class: 'button', target: '_top',
              href: '/#/manga?' + new URLSearchParams({ reader: '/title/' + id, downloads: item.title.slice(0, 100) }),
              text: 'Find torrent editions' })),
            el('details', { class: 'title-details' }, el('summary', { text: 'About & reading sources' }),
            names.length
              ? el(
                  'dl',
                  { class: 'names' },
                  names.map(([key, value]) => [
                    el('dt', { text: key }),
                    el('dd', { text: value, lang: key === 'Original' ? 'und' : null }),
                  ]),
                )
              : null,
            item.titles.alternatives.length
              ? el('p', {
                  class: 'muted',
                  text: `Also known as: ${item.titles.alternatives.join(' · ')}`,
                })
              : null,
            el(
              'div',
              { class: 'actions' },
              el('a', {
                class: 'button',
                href: allowedUrl(item.sourceUrl),
                target: '_blank',
                rel: 'noopener noreferrer',
                text: `View on ${providerName} ↗`,
              }),
              el('a', {
                class: 'button',
                href: `tachimanga://go?url=/global-search?query=${encodeURIComponent(encodeURIComponent(item.title))}`,
                text: 'Search in Tachimanga',
                'aria-describedby': 'tachimanga-note',
              }),
            ),
            el('p', { id: 'tachimanga-note', class: 'muted', text: 'Requires the separate Tachimanga app. Searches the sources you configured there; results and reading rights depend on those sources.' }),
            el(
              'dl',
              { class: 'facts' },
              facts.map(([key, value]) =>
                el('div', {}, el('dt', { text: key }), el('dd', { text: String(value) })),
              ),
            ),
            item.genres.length
              ? el(
                  'ul',
                  { class: 'chips' },
                  item.genres.map((genre) =>
                    el(
                      'li',
                      {},
                      el('a', { href: genreHash(provider?.id || startingSource(), genre), text: genre }),
                    ),
                  ),
                )
              : null,
            item.description
              ? el(
                  'div',
                  { class: 'description' },
                  item.description.split(/\n+/).map((part) => el('p', { text: part })),
                )
              : null,
            el('h3', { text: 'Where to read' }),
            el('p', {
              class: 'muted',
              text: 'Official services listed for this title. They open in a new tab; some need an account, a subscription or a supported region.',
            }),
            reading,
            el('p', {
              class: 'source',
              text: `Source: ${providerName}${stale ? ' (recently saved copy; the catalogue is not responding)' : ''}. Catalogue metadata does not grant chapter-reading rights.`,
            }),
            ),
          ),
        ),
      );
      if (ok) {
        document.title = `${item.title} · Manga · Sahilo`;
        view.focus();
        say('');
        void readingAction.load();
      }
    } catch (error) {
      showError(token, error, () => title(id));
    }
  }

  async function libraryView() {
    setTab('library');
    const { token, signal } = start();
    const deviceDownloads = el('section', {class:'library-downloads'}, el('h2',{text:'Downloads on this device'}),el('a',{class:'button',href:'#/downloads',text:'Open Downloads'}));
    if (downloadStore) verifyDownloadSession().then(()=>downloadStore.list()).then(entries=>{if(token!==route)return;deviceDownloads.append(el('p',{class:'muted',text:entries.length ? `${entries.length} chapter file${entries.length===1?'':'s'} saved in this browser.` : 'No chapter files downloaded on this device yet.'}),entries.length?el('ul',{class:'file-list'},entries.map(entry=>el('li',{},el('a',{href:'#/downloads',text:entry.title})))):null);}).catch(()=>{if(token===route)deviceDownloads.append(el('p',{class:'muted',text:'Browser download storage is unavailable.'}));});
    const list = el('ul', { class: 'grid' });
    const more = el('button', { class: 'button', type: 'button', text: 'Show more' });
    let page = 0;
    async function load() {
      if (more.disabled || token !== route) return;
      more.disabled = true;
      try {
        const result = await api(`/manga/api/library?page=${page + 1}`, { signal });
        if (token !== route) return;
        page = result.page;
        if (!result.total) {
          show(
            token,
            deviceDownloads,
            el(
              'div',
              { class: 'notice' },
              el('p', { text: 'Your saved title list is empty. Open a title and choose “Save title”.' }),
              el('a', { class: 'button', href: '#/discover', text: 'Browse catalogue' }),
            ),
          );
          say('');
          return;
        }
        list.append(
          ...result.items.map((entry) =>
            entry.item
              ? card(entry.item, `Added ${entry.addedAt.slice(0, 10)}`)
              : el(
                  'li',
                  { class: 'card missing' },
                  el('span', { class: 'card-title', text: 'Title unavailable' }),
                  el('span', {
                    class: 'card-meta',
                    text: `${entry.id} · no longer in the catalogue`,
                  }),
                ),
          ),
        );
        if (page === 1)
          show(
            token,
            deviceDownloads,
            el('h2', { text: `Saved titles (${result.total})` }),
            result.stale
              ? el('p', {
                  class: 'notice',
                  text: 'Showing a recently saved copy: the catalogue is not responding.',
                })
              : null,
            list,
            more,
          );
        more.hidden = !result.hasNextPage;
        say('');
      } catch (error) {
        if (page === 0) showError(token, error, libraryView);
        else if (token === route && error.name !== 'AbortError') say(error.message);
      } finally {
        more.disabled = false;
      }
    }
    more.addEventListener('click', load);
    await load();
  }

  const STATUS_TEXT = {
    pending: 'Pending review',
    searching: 'Looking for a source',
    available: 'Available',
    unavailable: 'No authorized source',
    declined: 'Declined',
  };

  async function requestsView(params) {
    setTab('requests');
    const { token, signal } = start();
    const titleInput = el('input', {
      id: 'request-title',
      name: 'title',
      required: true,
      minlength: '2',
      maxlength: '120',
      value: params.get('title') || '',
    });
    const note = el('textarea', { id: 'request-note', name: 'note', maxlength: '300', rows: '3' });
    const link = el('input', {
      id: 'request-link',
      name: 'link',
      type: 'url',
      maxlength: '500',
      placeholder: 'https://…',
      inputmode: 'url',
    });
    const submit = el('button', { class: 'button primary', type: 'submit', text: 'Send request' });
    const requestForm = el(
      'form',
      { class: 'request-form', novalidate: true },
      el('h2', { text: 'Request a title' }),
      el('p', {
        class: 'muted',
        text: 'Ask for a title that is missing, or for an official reading source. Requests are reviewed by the site owner.',
      }),
      el('label', { for: 'request-title', text: 'Title' }),
      titleInput,
      el('label', {
        for: 'request-note',
        text: 'Note (optional): author, original title, language',
      }),
      note,
      el('label', { for: 'request-link', text: 'Reference link (optional, public https page)' }),
      link,
      submit,
    );
    requestForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled || token !== route) return;
      if (titleInput.value.trim().length < 2) {
        say('Enter the title you want.');
        titleInput.focus();
        return;
      }
      submit.disabled = true;
      try {
        const result = await api('/manga/api/requests', {
          method: 'POST',
          body: { title: titleInput.value, note: note.value, link: link.value },
        });
        if (token !== route) return;
        say(
          result.duplicate
            ? result.alreadyMine
              ? 'You have already requested this title.'
              : 'Someone already requested this title; your support was added.'
            : 'Request sent. Its status will appear below.',
        );
        requestForm.reset();
        await renderList();
      } catch (error) {
        if (token === route) say(error.message);
      } finally {
        submit.disabled = false;
      }
    });
    const listHolder = el('div');
    async function renderList() {
      const { requests } = await api('/manga/api/requests', { signal });
      if (token !== route) return;
      listHolder.replaceChildren(
        el('h2', { text: session.owner ? 'All requests' : 'Your requests' }),
        requests.length
          ? el(
              'ul',
              { class: 'requests' },
              requests.map((entry) => {
                const badge = el('span', {
                  class: `badge ${entry.status}`,
                  text: STATUS_TEXT[entry.status] || entry.status,
                });
                const owner = session.owner ? ownerControls(entry) : null;
                return el(
                  'li',
                  {},
                  el(
                    'div',
                    {},
                    el('strong', { text: entry.title }),
                    el('p', {
                      class: 'muted',
                      text: `Requested ${entry.createdAt.slice(0, 10)} · ${entry.supporters} supporter${entry.supporters === 1 ? '' : 's'}${entry.updatedAt !== entry.createdAt ? ` · updated ${entry.updatedAt.slice(0, 10)}` : ''}`,
                    }),
                    session.owner && entry.note
                      ? el('p', { class: 'muted', text: `Note: ${entry.note}` })
                      : null,
                    session.owner && entry.link
                      ? el(
                          'p',
                          { class: 'muted' },
                          'Link (not visited by Sahilo): ',
                          el('a', {
                            href: entry.link,
                            rel: 'noopener noreferrer nofollow',
                            target: '_blank',
                            text: entry.link,
                          }),
                        )
                      : null,
                  ),
                  el(
                    'div',
                    { class: 'request-side' },
                    badge,
                    entry.catalogId
                      ? el('a', {
                          class: 'button',
                          href: `#/title/${entry.catalogId}`,
                          text: 'Open title',
                        })
                      : null,
                    owner,
                  ),
                );
              }),
            )
          : el('p', { class: 'muted', text: 'No requests yet.' }),
      );
    }
    function ownerControls(entry) {
      const select = el(
        'select',
        { 'aria-label': `Status for ${entry.title}` },
        Object.entries(STATUS_TEXT).map(([value, label]) =>
          el('option', { value, text: label, selected: value === entry.status }),
        ),
      );
      const id = el('input', {
        'aria-label': `Catalogue id for ${entry.title}`,
        placeholder: 'mu-12345',
        value: entry.catalogId || '',
        size: '10',
      });
      const save = el('button', { class: 'button', type: 'button', text: 'Save' });
      save.addEventListener('click', async () => {
        if (save.disabled || token !== route) return;
        save.disabled = true;
        try {
          await api(`/manga/api/requests/${entry.id}/status`, {
            method: 'POST',
            body: { status: select.value, catalogId: id.value.trim() || undefined },
          });
          if (token !== route) return;
          say(`Updated “${entry.title}”.`);
          await renderList();
        } catch (error) {
          if (token === route) say(error.message);
        } finally {
          save.disabled = false;
        }
      });
      return el('div', { class: 'owner-controls' }, select, id, save);
    }
    try {
      await renderList();
      if (!show(token, requestForm, listHolder)) return;
      if (params.get('title')) titleInput.focus();
      say('');
    } catch (error) {
      showError(token, error, () => requestsView(params));
    }
  }

  let downloadStore = null;
  const downloadURLs = new Set();
  const downloadLimit = 32 * 1024 * 1024;
  async function verifyDownloadSession() {
    const current = await api('/manga/api/session');
    if (!session.downloadScope || current.downloadScope !== session.downloadScope) {
      throw stopAccess('account_changed', 'Your account changed. Reopen Manga before opening downloads.');
    }
  }

  const canDownload = book => book.downloadable === true && !book.id?.startsWith('taddy-sss-') && !book.id?.startsWith('priv-');
  async function fetchComic(book, signal) {
    if (!canDownload(book)) throw new Error('Downloads are unavailable for this source.');
    const response = await fetch(`/manga/api/reader/books/${encodeURIComponent(book.id)}/download`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal, headers: { 'X-Streamio-Account': accountId } });
    if (response.status === 401) throw stopAccess('auth_required', 'Sign in again to download.');
    if (response.status === 409) throw stopAccess('account_changed', 'Your account changed. Reopen Manga.');
    if (!response.ok) throw new Error('The chapter could not be downloaded. Try again shortly.');
    if (!response.headers.get('content-type')?.startsWith('application/vnd.comicbook+zip')) throw new Error('The server did not return a supported comic archive.');
    if (Number(response.headers.get('content-length')) > downloadLimit) throw new Error('This chapter is too large for browser downloads.');
    const filename = /attachment; filename="([A-Za-z0-9_-]+\.cbz)"/.exec(response.headers.get('content-disposition') || '')?.[1];
    if (!filename || !response.body?.getReader) throw new Error('This browser could not receive the comic file.');
    const reader = response.body.getReader(); const chunks = []; let size = 0;
    try {
      for (;;) { const {done,value} = await reader.read(); if (done) break; size += value.byteLength; if (size > downloadLimit) { await reader.cancel(); throw new Error('This chapter is too large for browser downloads.'); } chunks.push(value); }
    } finally { reader.releaseLock(); }
    return { bookId: book.id, title: book.title, filename, blob: new Blob(chunks, {type:'application/vnd.comicbook+zip'}) };
  }
  function downloadButton(book, label = 'Download') {
    const token = route;
    const button = el('button', {class:'button download',type:'button',text:label});
    button.addEventListener('click', async () => {
      if (button.disabled || token !== route) return;
      if (!downloadStore) { say('Local downloads are unavailable in this browser. You can still read this chapter online.'); return; }
      button.disabled = true; button.textContent = 'Downloading…';
      try {
        const signal=controller.signal;
        await verifyDownloadSession();
        if(token!==route || signal.aborted)return;
        const entry = await fetchComic(book, signal);
        await verifyDownloadSession();
        if(token!==route || signal.aborted)return;
        await downloadStore.save(entry,{signal});
        if (token === route) navigate('#/downloads');
      } catch (error) { if (token === route && error.name !== 'AbortError') say(error.message); }
      finally { if (token === route) {button.disabled = false;button.textContent = label;} }
    });
    return button;
  }
  async function downloadsView() {
    setTab('downloads'); const {token} = start();
    try {
      if (!downloadStore) throw new Error('This browser cannot store local comic downloads. Your saved title list is still in Library.');
      await verifyDownloadSession(); if (token !== route) return;
      const entries = await downloadStore.list(); if (token !== route) return;
      const list = el('ul',{class:'file-list downloads-list'});
      show(token, el('h2',{text:'Downloads'}),
        el('p',{class:'muted',text:'Comic files saved in this browser on this device. Save CBZ for a comic reader, or save ZIP to Files and extract its ordered images. Signing out, clearing browser data or storage eviction can remove these copies.'}),
        el('p',{class:'muted',text:'A browser copy is not a confirmed system file. Offline reading in Sahilo is not available yet; exported CBZ files open in a compatible comic reader. On iPad, save ZIP to On My iPad, tap it in Files to extract, then open the numbered images.'}),
        entries.length ? list : el('div',{class:'notice'},el('p',{text:'No downloaded chapters on this device yet.'}),el('a',{class:'button primary',href:'#/files',text:'Find a chapter to download'})));
      say('');
      for (const entry of entries) {
        const save = el('button',{class:'button',type:'button',text:'Save CBZ to device'});
        const zip = el('button',{class:'button primary',type:'button',text:'Save ZIP to Files'});
        const remove = el('button',{class:'button',type:'button',text:'Remove browser copy'});
        remove.addEventListener('click', async () => {
          if (remove.disabled || token !== route) return;remove.disabled=true;
          try {await verifyDownloadSession();if(token!==route)return;await downloadStore.remove(entry.bookId);if(token===route)downloadsView();}
          catch(error){if(token===route){say(error.message);remove.disabled=false;}}
        });
        for(const [button,isZip] of [[save,false],[zip,true]]) button.addEventListener('click', async () => {
          if(button.disabled || token!==route)return;button.disabled=true;
          try {
            await verifyDownloadSession();if(token!==route)return;
            const stored=await downloadStore.get(entry.bookId);
            await verifyDownloadSession();if(token!==route)return;
            if(!stored)throw new Error('This browser copy is no longer available.');
            const blob=isZip?stored.blob.slice(0,stored.blob.size,'application/zip'):stored.blob;
            const url=URL.createObjectURL(blob);downloadURLs.add(url);
            window.setTimeout(()=>{URL.revokeObjectURL(url);downloadURLs.delete(url);},60000);
            const filename=isZip?entry.filename.replace(/\.cbz$/,'.zip'):entry.filename;
            if(embed) {
              if(!embed.download?.(url,filename,accountId)) throw new Error('Reopen Manga to export this chapter.');
            } else {
              const link=el('a',{href:url,download:filename,hidden:true});
              view.append(link);link.click();link.remove();
            }
            say('The file was handed to your browser. Check its downloads or choose Save to Files. Sahilo cannot confirm where you saved it.');
          }catch(error){if(token===route)say(error.message);}
          finally{if(token===route)button.disabled=false;}
        });
        const row = el('li',{},el('strong',{text:entry.title}),el('p',{class:'muted',text:`${(entry.byteSize / (1024*1024)).toFixed(1)} MiB · Saved in this browser`}),el('div',{class:'actions'},save,zip,remove));
        list.append(row);
      }
    } catch (error) { showError(token,error,downloadsView); }
  }
  const PUBLIC_SOURCE = 'taddy-sss';
  const PRIVATE_SOURCE = 'private';
  const PUBLIC_FEEDS_URL = '/manga/api/sources/public';
  const TADDY_FEED_URL = /^https:\/\/taddy\.org\/feeds\/sss\/comicseries\/[0-9a-f-]{36}$/;
  const TADDY_RIGHTS = 'https://3s-docs.org/creator-friendly-copyright-notice';
  const TADDY_POLICY = 'https://taddy.org/terms-of-service/developer-policy';
  const creatorLinks = creators => Array.isArray(creators) ? creators.slice(0, 12)
    .filter(creator => /^https:\/\/taddy\.org\/feeds\/sss\/creator\/[0-9a-f-]{36}$/.test(creator?.url || ''))
    .map((creator, index) => sourceLink(creator.url, creator.name || `Creator ${index + 1} ↗`)) : [];
  const sourceLink = (href, text) => el('a', { href, text, target: '_blank', rel: 'noopener noreferrer' });

  // Curated official feeds, checked through the normal adapter on 2026-11-14.
  // Suggestions are not installed or guaranteed readable until the API verifies them.
  const PUBLIC_SOURCE_SUGGESTIONS = [{
    id: 'ffccf57d-0959-4eef-90dc-a8fe1c402deb', title: 'Infinite Colours',
    url: 'https://taddy.org/feeds/sss/comicseries/ffccf57d-0959-4eef-90dc-a8fe1c402deb',
    description: 'Independent webcomic · Official SSS example feed',
  }, {
    id: 'e418408c-2d72-4a5b-8765-46df6b724d53', title: 'Dreams Broken : Purpose',
    url: 'https://taddy.org/feeds/sss/comicseries/e418408c-2d72-4a5b-8765-46df6b724d53',
  }, {
    id: '71113968-45a2-4c30-b770-655b57ae0de6', title: 'Monvana',
    url: 'https://taddy.org/feeds/sss/comicseries/71113968-45a2-4c30-b770-655b57ae0de6',
  }, {
    id: 'f4449114-7378-492d-96ac-a323bbb3b68b', title: 'LIFESTEAL',
    url: 'https://taddy.org/feeds/sss/comicseries/f4449114-7378-492d-96ac-a323bbb3b68b',
  }, {
    id: '95bba663-030c-4024-980b-fe9ef637d6a8', title: "I'll Find You",
    url: 'https://taddy.org/feeds/sss/comicseries/95bba663-030c-4024-980b-fe9ef637d6a8',
  }, {
    id: '3be54437-5b28-4ef1-8594-a47ab137a2c0', title: 'Honey & Cigarettes',
    url: 'https://taddy.org/feeds/sss/comicseries/3be54437-5b28-4ef1-8594-a47ab137a2c0',
  }, {
    id: 'b596f9f3-7a79-444f-90c1-d084f6f94012', title: 'HiLo Spirits',
    url: 'https://taddy.org/feeds/sss/comicseries/b596f9f3-7a79-444f-90c1-d084f6f94012',
  }, {
    id: '1a37536a-c9db-4c33-a977-99ebea72daa2', title: 'Notes and Nonsense',
    url: 'https://taddy.org/feeds/sss/comicseries/1a37536a-c9db-4c33-a977-99ebea72daa2',
  }];

  function publicSources(token, signal) {
    const input = el('input', { id: 'public-comic-feed', type: 'url', required: true, maxlength: '100',
      autocomplete: 'off', spellcheck: 'false', placeholder: 'https://taddy.org/feeds/sss/comicseries/…' });
    const add = el('button', { type: 'submit', class: 'button primary', text: '+ Add feed', disabled: true });
    const form = el('form', { class: 'public-source-form' }, el('label', { for: 'public-comic-feed', text: 'Taddy SSS feed URL' }),
      el('div', { class: 'files-search' }, input, add));
    const feedback = el('p', { class: 'source-feedback', role: 'status', 'aria-live': 'polite', tabindex: '-1', text: '' });
    const list = el('ul', { class: 'source-list public-source-grid', 'aria-label': 'Public comic sources' });
    const retry = el('button', { type: 'button', class: 'button', text: 'Retry shared feeds', hidden: true, onclick: () => refresh() });
    const section = el('section', { class: 'public-sources', 'aria-label': 'Public sources' },
      list, retry, feedback,
      el('p', { class: 'muted source-note', text: 'Public sources are shared with all readers.' }),
      el('details', { class: 'source-url-option' }, el('summary', { text: 'More options' }), form,
        el('p', { class: 'muted', text: 'Online reading only; downloads are unavailable.' }),
        el('p', { class: 'source-links source-permissions' }, sourceLink(TADDY_RIGHTS, 'Display permissions'), ' · ', sourceLink(TADDY_POLICY, 'Taddy developer policy'))));
    let adding = false, listReady = false, loadRevision = 0, entries = [], canRemove = false;
    const quickButtons = new Map(), readLinks = new Map(), blocked = new Set();
    const entryId = entry => entry.id || (TADDY_FEED_URL.test(entry.sourceUrl || '') ? entry.sourceUrl.split('/').pop() : '');
    const updateControls = () => {
      add.disabled = adding || !listReady;
      input.disabled = adding;
      for (const [id, button] of quickButtons) button.disabled = adding || !listReady || blocked.has(id);
    };
    function render() {
      quickButtons.clear(); readLinks.clear();
      const installed = new Map(entries.map(entry => [entryId(entry), entry]));
      const suggestions = new Set(PUBLIC_SOURCE_SUGGESTIONS.map(item => item.id));
      const rows = [...PUBLIC_SOURCE_SUGGESTIONS.map(suggestion => ({ suggestion, entry: installed.get(suggestion.id) })),
        ...entries.filter(entry => !suggestions.has(entryId(entry))).map(entry => ({ entry }))];
      list.replaceChildren(...rows.map(({ suggestion, entry }) => {
        const id = entry ? entryId(entry) : suggestion.id;
        const title = entry?.title || suggestion?.title || 'Taddy comic feed';
        const sourceUrl = entry?.sourceUrl || suggestion?.url;
        const removed = blocked.has(id);
        const stateText = entry ? (entry.available ? '✓ Added · Online' : 'Added · Unavailable') : removed ? 'Unavailable · Removed' : 'Public feed';
        const card = el('li', { class: 'source-card source-row', 'data-source-id': id },
          el('div', { class: 'source-main' }, el('h4', { dir: 'auto', text: title }),
            el('span', { class: `source-state ${entry?.available ? 'ready' : ''}`, text: stateText })));
        const actions = el('div', { class: 'source-actions' });
        if (!entry) {
          const button = el('button', { type: 'button', class: 'button primary source-add', text: removed ? '–' : '+',
            title: removed ? `${title} unavailable` : `Add ${title} for all readers`,
            'aria-label': removed ? `${title} unavailable` : `Add ${title} for all readers` });
          quickButtons.set(id, button);
          button.addEventListener('click', () => { if (!button.disabled) void submitSource(sourceUrl, id, button); });
          actions.append(button);
        } else if (entry.available && readerIdPattern.test(entry.seriesId || '')) {
          const read = el('a', { class: 'button primary', href: resumeHash(entry.seriesId), text: 'Read', 'aria-label': `Read ${title}` });
          readLinks.set(id, read); actions.append(read);
        }
        card.append(actions);
        // Secondary material stays behind one per-source Details disclosure.
        const detailItems = [];
        if (entry && !entry.available) detailItems.push(el('p', { class: 'muted', text: 'This feed could not be verified. Try refreshing before reading.' }));
        if (removed && !entry) detailItems.push(el('p', { class: 'muted', text: 'This source was removed by the site owner.' }));
        if (entry?.available && entry.attribution) detailItems.push(el('p', { class: 'muted', dir: 'auto', text: entry.attribution }));
        if (entry?.available && Number.isInteger(entry.chapters)) detailItems.push(el('p', { class: 'source-chapters', text: `${entry.chapters} chapters` }));
        const links = [];
        if (TADDY_FEED_URL.test(sourceUrl || '')) links.push(sourceLink(sourceUrl, 'Original feed ↗'));
        if (entry?.available && entry.creators?.length) links.push(sourceLink(TADDY_RIGHTS, 'Permissions ↗'), ...creatorLinks(entry.creators));
        if (links.length) detailItems.push(el('div', { class: 'actions source-links' }, ...links));
        const details = el('details', { class: 'source-credits source-details' }, el('summary', { text: 'Details', 'aria-label': `Details for ${title}` }), ...detailItems);
        if (entry && canRemove && session.owner) {
          const remove = el('button', { type: 'button', class: 'button', text: 'Remove shared feed' });
          const confirm = el('button', { type: 'button', class: 'button', text: 'Confirm removal', hidden: true });
          const cancel = el('button', { type: 'button', class: 'button', text: 'Keep feed', hidden: true });
          remove.addEventListener('click', () => { remove.hidden = true; confirm.hidden = cancel.hidden = false; confirm.focus(); });
          cancel.addEventListener('click', () => { remove.hidden = false; confirm.hidden = cancel.hidden = true; remove.focus(); });
          confirm.addEventListener('click', async () => {
            if (confirm.disabled || adding || token !== route) return;
            confirm.disabled = cancel.disabled = true;
            try {
              await api(`${PUBLIC_FEEDS_URL}/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
              if (token !== route) return;
              blocked.add(id); entries = entries.filter(item => entryId(item) !== id); render();
              await refresh('Shared feed removed for all readers.');
              if (token === route) feedback.focus();
            } catch (error) { if (token === route && error.name !== 'AbortError') feedback.textContent = error.message; }
            finally { confirm.disabled = cancel.disabled = false; }
          });
          details.append(el('div', { class: 'actions source-remove' }, remove, confirm, cancel));
        }
        card.append(details);
        return card;
      }));
      updateControls();
    }
    async function refresh(message = '') {
      const revision = ++loadRevision;
      listReady = false; retry.hidden = true; retry.disabled = true; updateControls();
      feedback.textContent = message || 'Checking shared feeds…';
      try {
        const result = await api(PUBLIC_FEEDS_URL, { signal });
        if (token !== route || revision !== loadRevision) return false;
        entries = Array.isArray(result.entries) ? result.entries : [];
        canRemove = Boolean(result.canRemove); listReady = true; render();
        feedback.textContent = message || '';
        return true;
      } catch (error) {
        if (token !== route || revision !== loadRevision || error.name === 'AbortError') return false;
        feedback.textContent = `${message ? message + ' ' : ''}Could not refresh shared feeds. ${error.message}`;
        retry.hidden = false; return false;
      } finally {
        if (token === route && revision === loadRevision) { retry.disabled = false; updateControls(); }
      }
    }
    async function submitSource(url, id, button) {
      if (adding || !listReady || token !== route || blocked.has(id)) return;
      adding = true; updateControls();
      const label = button.textContent; button.textContent = '…'; button.setAttribute('aria-busy', 'true');
      feedback.textContent = 'Verifying the public feed…';
      try {
        const result = await api(PUBLIC_FEEDS_URL, { method: 'POST', signal, body: { url } });
        if (token !== route) return;
        if (result.entry) {
          const savedId = entryId(result.entry);
          entries = [...entries.filter(entry => entryId(entry) !== savedId), result.entry];
          render();
        }
        if (!id) input.value = '';
        await refresh(result.duplicate ? 'This feed is already shared.' : 'Source added for all readers. Choose Read to open it here.');
        if (token === route && id) readLinks.get(id)?.focus();
      } catch (error) {
        if (token !== route || error.name === 'AbortError') return;
        if (id && error.code === 'source_removed') { blocked.add(id); render(); }
        feedback.textContent = error.message;
      } finally {
        adding = false;
        if (token === route) { button.textContent = label; button.removeAttribute('aria-busy'); updateControls(); }
      }
    }
    form.addEventListener('submit', event => { event.preventDefault(); void submitSource(input.value.trim(), '', add); });
    render(); void refresh();
    return section;
  }

  function mangaDexRemovals(token, signal) {
    const notice = el('p', { class: 'muted', role: 'status', text: 'Loading content removals…' });
    const list = el('ul', { class: 'source-list' });
    const kind = el('select', { 'aria-label': 'Content to remove' },
      ['manga', 'group', 'chapter'].map(value => el('option', { value, text: value === 'manga' ? 'Series' : value === 'group' ? 'Translation group' : 'Chapter' })));
    const language = el('select', { 'aria-label': 'Removal language' },
      [['all', 'All languages'], ['en', 'English'], ['ar', 'Arabic']].map(([value, text]) => el('option', { value, text })));
    const identifier = el('input', { type: 'text', required: true, maxlength: '36', 'aria-label': 'MangaDex identifier', placeholder: 'MangaDex identifier' });
    const submit = el('button', { type: 'submit', class: 'button', text: 'Remove from reading' });
    let busy = false;
    const change = async (method, suffix = '', body) => {
      if (busy || token !== route) return;
      busy = true; submit.disabled = true;
      try {
        await api('/manga/api/sources/mangadex/removals' + suffix, { method, body, signal });
        if (token === route) await sourcesView();
      } catch (error) { if (token === route) notice.textContent = error.message || 'The content removal could not be saved.'; }
      finally { busy = false; submit.disabled = false; }
    };
    const section = el('details', { class: 'source-more' }, el('summary', { text: 'Manage MangaDex content removals' }),
      el('p', { class: 'muted', text: 'Honor publisher and translation-group removal requests here. Changes apply to reading immediately. Provider restrictions remain enforced.' }),
      el('form', { class: 'source-add-form', onsubmit: event => {
        event.preventDefault(); void change('POST', '', { kind: kind.value, id: identifier.value.trim().toLowerCase(), language: language.value });
      } }, kind, language, identifier, submit), notice, list);
    api('/manga/api/sources/mangadex/removals', { signal }).then(result => {
      if (token !== route || busy) return;
      notice.textContent = result.entries.length ? 'Removed content is unavailable to every account.' : 'No additional content removals.';
      list.replaceChildren(...result.entries.map(entry => el('li', { class: 'source-card source-row' },
        el('span', { class: 'muted', text: `${entry.kind} · ${entry.language} · ${entry.id}` }),
        el('button', { type: 'button', class: 'button', text: 'Restore listing', onclick: () => {
          void change('DELETE', `/${encodeURIComponent(entry.kind)}/${encodeURIComponent(entry.id)}?language=${encodeURIComponent(entry.language)}`);
        } }))));
    }).catch(error => { if (token === route) notice.textContent = error.message || 'Content removals could not be loaded.'; });
    return section;
  }
  async function sourcesView() {
    setTab('sources'); const {token, signal} = start();
    const connected = el('li', {class:'source-card source-row', 'aria-live':'polite', 'aria-atomic':'true'},
      el('div', {class:'source-main'}, el('h3', {text:'Sahilo library'}), el('span', {class:'source-state', text:'Checking…'})));
    show(token,
      el('div', {class:'section-heading reading-source-heading'}, el('h2',{text:'Sources'})),
      el('ul',{class:'source-list reading-source-grid'}, connected,
        readingSources().filter(([id]) => id.startsWith('mangadex-')).map(([id, name]) =>
          el('li', { class: 'source-card source-row' },
            el('div', { class: 'source-main' }, el('h3', { text: name }), el('span', { class: 'source-state ready', text: 'In-app' })),
            el('div', { class: 'source-actions' }, el('a', { class: 'button primary', href: filesHash('', 1, id), text: 'Open', 'aria-label': `Open ${name}` })))),
        (session.readingSources||[]).filter(source=>allowedUrl(source.url)).map(source=>el('li',{class:'source-card source-row'},
          el('div',{class:'source-main'}, el('h3',{dir:'auto',text:source.name}), el('span',{class:'source-state external',text:'Website'})),
          el('div',{class:'source-actions'}, el('a',{class:'button',href:source.url,target:'_blank',rel:'noopener noreferrer',
            text:'Open site ↗','aria-label':`Open ${source.name} website`})))),
        session.privateReader ? el('li',{class:'source-card source-row'},
          el('div',{class:'source-main'}, el('h3',{text:'Private library'}), el('span',{class:'source-state',text:'Yours'})),
          el('div',{class:'source-actions'}, el('a',{class:'button primary',href:filesHash('', 1, PRIVATE_SOURCE),text:'Open','aria-label':'Open your private library'}))) : null),
      session.publicReadingSources ? publicSources(token, signal) : null,
      session.mangadexSources?.length ? el('p', { class: 'muted', text: 'MangaDex reading is free. Available chapters vary by title and language; credit belongs to MangaDex and the listed translation groups.' }) : null,
      session.owner && session.mangadexSources?.length ? mangaDexRemovals(token, signal) : null);
    say('');
    try {
      const reader = await api('/manga/api/reader/status', {signal});
      if (token !== route) return;
      const name = (reader.name === 'Read in Sahlio' || reader.name === 'Read in Streamio' || reader.name === 'Read in Sahilo') ? 'Sahilo library' : (reader.name || 'Sahilo library');
      connected.replaceChildren(
        el('div', {class:'source-main'}, el('h3', {dir:'auto', text:name}),
          el('span', {class:`source-state ${reader.available ? 'ready' : ''}`, text:reader.available ? 'In-app' : 'Not connected'})),
        reader.available ? el('div', {class:'source-actions'}, el('a', {class:'button primary', href:'#/files', text:'Read', 'aria-label':`Read ${name}`})) : null);
    } catch (error) {
      if (token !== route) return;
      connected.replaceChildren(
        el('div', {class:'source-main'}, el('h3', {text:'Sahilo library'}), el('span', {class:'source-state', text:'Unavailable'})),
        el('div', {class:'source-actions'}, el('button', {type:'button',class:'button',text:'Try again',onclick:sourcesView})));
    }
  }

  const readerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
  const pageNumber = (value, fallback = 1) => /^\d{1,6}$/.test(String(value ?? '')) && Number(value) >= 1 ? Number(value) : fallback;
  const filesHash = (query, page = 1, source = '') => `#/files?${new URLSearchParams({ q: query, page: String(page), ...(source ? { source } : {}) })}`;
  const sourceFromId = id => id.startsWith('md-en-') ? 'mangadex-en' : id.startsWith('md-ar-') ? 'mangadex-ar'
    : id.startsWith('taddy-sss-') ? PUBLIC_SOURCE : id.startsWith('priv-') ? PRIVATE_SOURCE : '';
  const readingSources = () => [['', 'Sahilo library'], ...(session.publicReadingSources ? [[PUBLIC_SOURCE, 'Shared public feeds']] : []),
    ...(session.privateReader ? [[PRIVATE_SOURCE, 'Private library']] : []),
    ...[['mangadex-en', 'MangaDex · English'], ['mangadex-ar', 'MangaDex · Arabic']].filter(([id]) => session.mangadexSources?.includes(id))];
  function fileSources(selected) {
    if (readingSources().length <= 1) return null;
    return el('nav', { class: 'actions file-sources', 'aria-label': 'Choose reading source' },
      readingSources().map(([id, name]) =>
          el('a', { class: `button ${id === selected ? 'primary' : ''}`, href: filesHash('', 1, id),
            'aria-current': id === selected ? 'page' : null, text: name })));
  }
  const taddyRasterName = /^[a-z0-9_-]{1,80}\.(?:webp|jpe?g|png|gif)$/i;
  function originalTaddyImage(value, id, story = false) {
    if (typeof value !== 'string' || value.length > 265 || /\s/.test(value)) return null;
    const parts = value.split('/');
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
    if (parts[0] !== 'https:' || parts[1] !== '' || parts[2] !== (story ? 'ay1.taddy.org' : 'ax1.taddy.org') ||
        parts.length !== (story ? 7 : 6) || !parts.slice(3, -1).every(part => uuid.test(part)) ||
        !taddyRasterName.test(parts.at(-1)) || id !== `taddy-sss-${parts[3]}${story ? '_' + parts[4] : ''}`) return null;
    return value;
  }
  const resumeHash = id => `#/resume/${encodeURIComponent(id)}`;
  const booksHash = (id, page = 1) => `#/files/series/${encodeURIComponent(id)}?page=${page}`;
  const bookHash = (id, page, series = '') => `#/read/${encodeURIComponent(id)}?${new URLSearchParams({ ...(page ? { page: String(page) } : {}), ...(series ? { series } : {}) })}`;
  function readerPagination(page, hasNextPage, href) {
    return el('nav', { class: 'actions', 'aria-label': 'Library pages' },
      page > 1 ? el('a', { class: 'button', href: href(page - 1), text: 'Previous results' }) : null,
      el('span', { class: 'muted', text: `Page ${page}` }),
      hasNextPage ? el('a', { class: 'button', href: href(page + 1), text: 'Next results' }) : null,
    );
  }
  function publisherEntry() {
    return el('section', { class: 'publisher-entry', 'aria-label': 'Publisher previews' },
      el('h2', { text: 'Publisher previews' }),
      el('p', { class: 'muted', text: 'Read publisher-provided samples here through Google Books. Pages vary by edition and location; previews are not complete books.' }),
      el('a', { class: 'button', href: '#/publisher', text: 'Find a preview by ISBN' }),
      el('a', { class: 'button google-preview', href: '#/publisher?isbn=9781613138229', 'aria-label': 'Google Preview: The Shinsengumi' },
        el('span', { text: 'The Shinsengumi' }), el('img', { src: '/publisher-preview/preview-button.svg', alt: 'Google Preview', width: '88', height: '31' })));
  }
  function publisherView(params) {
    setTab('files'); const { token } = start();
    const input = el('input', { id: 'publisher-isbn', inputmode: 'text', autocomplete: 'off', maxlength: '24', placeholder: '9781613138229', 'aria-label': 'ISBN of the exact edition' });
    const previewForm = el('form', { class: 'files-search' }, input,
      el('button', { type: 'submit', class: 'button google-preview', 'aria-label': 'Open Google Preview' },
        el('img', { src: '/publisher-preview/preview-button.svg', alt: 'Google Preview', width: '88', height: '31' })));
    previewForm.addEventListener('submit', event => {
      event.preventDefault(); if (token === route) navigate(`#/publisher?${new URLSearchParams({ isbn: input.value.trim() })}`);
    });
    show(token, el('a', { href: '#/files', text: '← Back to Read now' }),
      el('h2', { text: 'Publisher preview' }),
      el('p', { class: 'muted', text: 'Enter the ISBN of an edition to check its Google Books preview. Availability and page limits are set by the publisher and your location. Preview pages cannot be downloaded here.' }), previewForm);
    say('');
    const isbn = (params.get('isbn') || '').replace(/[ -]/g, '').toUpperCase();
    if (!isbn) return;
    input.value = isbn;
    const valid = /^\d{13}$/.test(isbn) ? [...isbn].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10 === 0
      : /^\d{9}[\dX]$/.test(isbn) && [...isbn].reduce((sum, digit, i) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - i), 0) % 11 === 0;
    if (!valid) { say('Enter a valid 10- or 13-digit ISBN.'); return; }
    // Preview progress stays on this browser, separated from full chapter progress and each account.
    const key = `streamio-publisher-preview:v1:${accountId}`;
    const savedPages = () => {
      try {
        const values = JSON.parse(window.localStorage.getItem(key) || '[]');
        return Array.isArray(values) ? values.filter(item => item && /^\d{9}[\dX]$|^\d{13}$/.test(item.isbn) && Number.isInteger(item.page) && item.page >= 1 && item.page <= 9999).slice(0, 50) : [];
      } catch { return []; }
    };
    const saved = savedPages().find(item => item.isbn === isbn);
    const frame = el('iframe', { class: 'publisher-frame', title: 'Google Books publisher preview', sandbox: 'allow-scripts', referrerpolicy: 'no-referrer',
      src: `/publisher-preview/?${new URLSearchParams({ isbn, ...(saved ? { page: String(saved.page) } : {}) })}` });
    const progress = el('p', { class: 'muted', role: 'status', text: saved ? `Opening your saved preview page ${saved.page}…` : 'Opening preview…' });
    const clear = el('button', { type: 'button', class: 'button', text: 'Forget saved preview page' });
    let remember = true;
    clear.addEventListener('click', () => {
      remember = false;
      try { window.localStorage.setItem(key, JSON.stringify(savedPages().filter(item => item.isbn !== isbn))); } catch { /* Storage may be disabled. */ }
      progress.textContent = 'Preview progress cleared. Close and reopen to remember your page again.';
    });
    const onMessage = event => {
      const data = event.data;
      if (token !== route || event.source !== frame.contentWindow || event.origin !== 'null' || !data || data.type !== 'streamio-publisher-preview' || data.isbn !== isbn) return;
      if (data.status === 'loaded' && Number.isInteger(data.page) && data.page >= 1 && data.page <= 9999) {
        if (!remember) return;
        try {
          window.localStorage.setItem(key, JSON.stringify([{ isbn, page: data.page }, ...savedPages().filter(item => item.isbn !== isbn)].slice(0, 50)));
          progress.textContent = `Preview page ${data.page} · Saved on this device`;
        } catch { progress.textContent = `Preview page ${data.page} · This browser cannot save your place`; }
      } else if (['invalid', 'unavailable', 'error', 'timeout'].includes(data.status)) {
        progress.textContent = 'This preview could not be opened. Check the message below or try another edition.';
      }
    };
    window.addEventListener('message', onMessage);
    previewCleanup = () => { window.removeEventListener('message', onMessage); frame.remove(); };
    view.append(progress, el('div', { class: 'actions' }, clear,
      el('a', { class: 'button', href: `https://books.google.com/books?vid=ISBN${encodeURIComponent(isbn)}`, target: '_blank', rel: 'noopener noreferrer', text: 'Open on Google Books' })), frame);
  }
  async function filesView(params) {
    setTab('files');
    const { token, signal } = start();
    const query = (params.get('q') || '').slice(0, 100);
    const page = pageNumber(params.get('page'));
    const selected = params.get('source') || '';
    if (!readingSources().some(([id]) => id === selected)) {
      show(token, el('h2', { text: 'Reading source unavailable' }), fileSources(selected)); say('Choose another reading source.');
      return;
    }
    try {
      const reader = await api('/manga/api/reader/status' + (selected ? '?' + new URLSearchParams({ source: selected }) : ''), { signal });
      if (token !== route) return;
      if (!reader.available) {
        show(token, el('h2', { text: 'My files' }), fileSources(selected), el('div', { class: 'notice' },
          el('p', { text: 'An authorized file library is not connected yet.' }),
          el('p', { text: 'The site owner can configure a Komga library containing files they have permission to use. You can still search metadata and save titles while reader setup is pending.' }),
        ));
        say('Reader setup is required.');
        return;
      }
      const result = await api(`/manga/api/reader/series?${new URLSearchParams({ q: query, page: String(page), ...(selected ? { source: selected } : {}) })}`, { signal });
      if (token !== route) return;
      const mangaDexLanguage = selected === 'mangadex-en' ? 'English' : selected === 'mangadex-ar' ? 'Arabic' : null;
      const searchLabel = mangaDexLanguage ? 'Search MangaDex' : selected === PUBLIC_SOURCE ? 'Search public feeds' : 'Search my files';
      const input = el('input', { type: 'search', value: query, maxlength: '100', 'aria-label': searchLabel, placeholder: searchLabel });
      const searchForm = el('form', { class: 'files-search' }, input, el('button', { type: 'submit', class: 'button primary', text: 'Search' }));
      searchForm.addEventListener('submit', (event) => { event.preventDefault(); if (token === route) navigate(filesHash(input.value.trim(), 1, selected)); });
      const cover = series => {
        const original = originalTaddyImage(series.coverUrl, series.id);
        const local = series.coverBookId && readerIdPattern.test(series.coverBookId) ?
          `/manga/api/reader/books/${encodeURIComponent(series.coverBookId)}/pages/1?account=${encodeURIComponent(accountId || '')}` : null;
        const src = selected === PUBLIC_SOURCE ? original : local;
        return src ? el('a', { href: booksHash(series.id), class: 'reader-series-cover', 'aria-label': `Read ${series.title}` },
          el('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })) : null;
      };
      show(token,
        el('h2', { text: reader.name || 'My authorized library' }),
        el('p', { class: 'muted', text: selected === PUBLIC_SOURCE ?
          'Read permitted chapters from public Taddy comic feeds. Your reading progress stays private.' :
          mangaDexLanguage ? `Browse available ${mangaDexLanguage} chapters on MangaDex. Your progress is private.` :
          reader.description || 'Read the library shared with your account. Progress is private to you.' }),
        fileSources(selected), searchForm,
        result.incomplete ? el('p', { class: 'notice', role: 'status', text: 'Some public feeds could not be verified. Results may be incomplete; check Sources for their status.' }) : null,
        result.items.length ? el('ul', { class: 'file-list reader-series' }, result.items.map((series) => el('li', {},
          cover(series),
          el('a', { href: booksHash(series.id), class: 'file-title', dir: 'auto', text: series.title }),
          series.description ? el('p', { class: 'muted', dir: 'auto', text: series.description.length > 180 ? `${series.description.slice(0, 177)}…` : series.description }) : null,
          el('div', {class:'reader-entry-actions', dir:'ltr'},
            el('a', {class:'button primary', href:resumeHash(series.id), text:series.hasResume ? 'Continue reading' : 'Read'}),
            el('a', {class:'button', href:booksHash(series.id), text:'Chapters'})),
        ))) : el('p', { class: 'notice', text: selected === PUBLIC_SOURCE ? 'No verified public feeds match this view.' :
          mangaDexLanguage ? 'No matching MangaDex titles on this page.' :
          query ? 'No matching files in this library.' : 'There are no series on this page of the connected library.' }),
        readerPagination(result.page, result.hasNextPage, (next) => filesHash(query, next, selected)),
        selected === PUBLIC_SOURCE ? el('a', { class: 'button', href: '#/sources', text: 'Manage shared feeds' }) : null,
        !selected ? publisherEntry() : null,
      );
      say('');
    } catch (error) {
      showError(token, error, () => filesView(params));
      if (token === route && !accessStopped && error.name !== 'AbortError') {
        const links = fileSources(selected);
        if (links) view.append(links);
        if (selected === PUBLIC_SOURCE) view.append(el('a', { class: 'button', href: '#/sources', text: 'Check shared feeds' }));
      }
    }
  }
  async function booksView(id, params) {
    setTab('files');
    const { token, signal } = start();
    const page = pageNumber(params.get('page'));
    try {
      const result = await api(`/manga/api/reader/series/${encodeURIComponent(id)}/books?page=${page}`, { signal });
      if (token !== route) return;
      show(token,
        el('a', { href: sourceFromId(id) ? filesHash('', 1, sourceFromId(id)) : '#/files', text: '← Back to Read now' }),
        el('h2', { text: 'Chapters & books' }),
        el('p', { class: 'muted', text: sourceFromId(id).startsWith('mangadex-') ?
          'MangaDex · Read available hosted chapters here. External publisher entries and downloads are unavailable in this reader.' : sourceFromId(id) === PUBLIC_SOURCE ?
          'Shared public feed · Read permitted chapters here. Downloads are unavailable.' :
          'Read here and keep your place. Download buttons appear for chapters that support saving.' }),
        result.incomplete === true ? el('div', { class: 'notice', role: 'status' },
          el('p', { text: 'Some chapters are temporarily unavailable. You can read the available chapters or check another page.' }),
          el('button', { class: 'button', type: 'button', text: 'Retry unavailable chapters', onclick: () => { if (token === route) booksView(id, params); } })) : null,
        result.items.length ? el('ul', { class: 'file-list' }, result.items.map((book) => el('li', {},
          el('strong', { dir: 'auto', text: book.title }),
          book.attribution ? el('p', { class: 'muted', dir: 'auto', text: book.attribution }) : null,
          el('p', { class: 'muted', text: [book.number ? `Book ${book.number}` : '', `${book.pageCount} pages`, book.started || book.page > 1 || book.completed ? `Page ${book.page} of ${book.pageCount}${book.position?.offset > 0 ? ` · ${Math.round(book.position.offset * 100)}% down page` : ''}` : 'Not started'].filter(Boolean).join(' · ') }),
          book.pageCount > 0 ? el('a', { class: 'button primary', href: bookHash(book.id, null, id), text: book.started || book.page > 1 || book.completed ? 'Continue reading' : 'Read' }) : el('span', { class: 'muted', text: 'No readable pages available.' }),
          book.started || book.page > 1 || book.completed ? el('a', {class:'button',href:bookHash(book.id,1,id)+'&start=1',text:'Start over'}) : null,
          canDownload(book) ? downloadButton(book) : null,
        ))) : el('p', { class: 'notice', text: 'There are no readable books on this page.' }),
        readerPagination(result.page, result.hasNextPage, (next) => booksHash(id, next)),
      );
      say('');
    } catch (error) { showError(token, error, () => booksView(id, params)); }
  }
  async function resumeSeries(id) {
    setTab('files');
    const { token, signal } = start();
    try {
      await Promise.all([...progressJobs.values()].map(job => job.promise));
      if (token !== route) return;
      const result = await api(`/manga/api/reader/series/${encodeURIComponent(id)}/resume`, {signal});
      if (token !== route) return;
      if (!result.book || !readerIdPattern.test(result.book.id) || result.book.seriesId !== id) {
        show(token, el('p', {class:'notice',text:'We could not open a chapter automatically. View chapters to choose an available chapter.'}),
          el('a',{class:'button',href:booksHash(id),text:'View chapters'}));
        return;
      }
      navigate(bookHash(result.book.id, null, id));
    } catch (error) { showError(token, error, () => resumeSeries(id)); }
  }
  function continueShelf(token, signal) {
    const container = el('section', {class:'reader-continue', dir:'ltr'});
    container.append(el('div',{class:'shelf-heading'},el('h2',{text:'Read in Sahilo'}),
      el('a',{class:'button primary',href:'#/files',text:'Read'})));
    api('/manga/api/reader/continue',{signal}).then(result => {
      if (token !== route || !Array.isArray(result.items)) return;
      const books = result.items.filter(book => readerIdPattern.test(book.id || '') && readerIdPattern.test(book.seriesId || '')).slice(0,8);
      if (!books.length) return;
      container.append(el('h3',{text:'Continue reading'}),
        el('ul',{class:'continue-list'},books.map(book => el('li',{},
          el('strong',{dir:'auto',text:book.title}),
          el('p',{class:'muted',text:`Page ${book.page} of ${book.pageCount}`}),
          el('a',{class:'button primary',href:bookHash(book.id,null,book.seriesId),text:'Continue reading'})))));
    }).catch(error => {
      if (token === route && !accessStopped && error.name !== 'AbortError') container.append(el('p',{class:'muted',text:'Saved positions could not be loaded. Open Read to try again.'}));
    });
    return container;
  }
  // Serialize progress per book. A slower save for an old page cannot overwrite the newest page.
  const progressJobs = new Map();
  function queueProgress(id, body, report) {
    const existing = progressJobs.get(id);
    if (existing) { existing.next = { body, report }; return; }
    const job = { next: { body, report } };
    progressJobs.set(id, job);
    job.promise = (async () => {
      while (job.next) {
        const next = job.next;
        job.next = null;
        try {
          const writeController = new AbortController();
          const timeout = window.setTimeout(() => writeController.abort(), 8000);
          try {
            const result = await api(`/manga/api/reader/books/${encodeURIComponent(id)}/progress`, { method:'POST', body:next.body, keepalive:true, signal:writeController.signal });
            next.report(null, result);
          } finally { window.clearTimeout(timeout); }
        } catch (error) { next.report(error); }
      }
      progressJobs.delete(id);
    })();
  }
  async function readerView(id, params, selection = null) {
    setTab('files');
    const { token, signal } = start();
    try {
      if ((!params.has('page') || params.get('restore') === '1') && progressJobs.has(id)) await progressJobs.get(id).promise;
      if (token !== route) return;
      let book = await api(`/manga/api/reader/books/${encodeURIComponent(id)}`, { signal });
      if (token !== route) return;
      let chosen = null;
      if (book.resumeConflict) {
        const conflict = book.resumeConflict;
        const snapshot = JSON.stringify(conflict);
        if (selection?.snapshot === snapshot && ['local', 'source'].includes(selection.take)) chosen = conflict[selection.take];
        if (!chosen) {
          const choose = take => { if (token === route && !accessStopped) readerView(id, params, { snapshot, take }); };
          show(token,
            el('h2', { text: 'Choose your saved place' }),
            el('p', { class: 'notice', dir: 'ltr', text: conflict.reason === 'save_uncertain'
              ? 'The previous save could not be confirmed. The library may have saved it. Choose a place before reading. No position is selected automatically.'
              : 'Sahilo and the library report different places. Their order is unknown. Choose where to continue.' }),
            el('div', { class: 'actions', dir: 'ltr' },
              conflict.local ? el('button', { type: 'button', class: 'button primary', text: `Use Sahilo place · Page ${conflict.local.page}`, onclick: () => choose('local') }) : null,
              el('button', { type: 'button', class: 'button', text: `Use library place · Page ${conflict.source.page}`, onclick: () => choose('source') })),
            el('a', { class: 'button', href: '#/files', text: 'Back to reading library' }));
          say('');
          return;
        }
        book = { ...book, ...chosen, position: chosen.position, resumeConflict: undefined };
      }
      if (!Number.isSafeInteger(book.pageCount) || book.pageCount < 1 || book.pageCount > 100000) throw new Error('This book has no supported readable pages.');
      const page = chosen ? chosen.page : params.get('restore') === '1' ? pageNumber(book.page) : params.has('page') ? pageNumber(params.get('page'), 0) : pageNumber(book.page);
      if (!page || page > book.pageCount) throw new Error('That page is outside this book. Return to My files to resume reading.');
      const series = readerIdPattern.test(book.seriesId || '') ? book.seriesId : readerIdPattern.test(params.get('series') || '') ? params.get('series') : '';
      // Keep resume intent in the shell URL so reloading a continuous chapter restores its newest saved page.
      if (embed && !params.has('page') && !chosen) { embed.replace(bookHash(id, page, series).slice(1) + '&restore=1'); return; }
      const restarting = !chosen && page === 1 && params.get('start') === '1';
      const resuming = Boolean(chosen) || (page === book.page && params.get('start') !== '1');
      const savedPosition = resuming && book.position;
      if (savedPosition) {
        for (const [key, values] of Object.entries({mode:['paged','webtoon'],direction:['ltr','rtl'],fit:['width','page']})) {
          if (values.includes(savedPosition[key])) readerSettings[key] = savedPosition[key];
        }
      }
      if (!savedPosition && readerSettings.series !== series && book.layout === 'webtoon' && window.StreamioWebtoon) readerSettings.mode = 'webtoon';
      const noteOwner = accountId;
      const ownsNotes = () => token === route && !accessStopped && accountId === noteOwner && (!window.localStorage.getItem('streamio-account') || window.localStorage.getItem('streamio-account') === noteOwner) ? noteOwner : null;
      const noteStore = window.StreamioReaderTools?.create({ storage: { getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value) }, owner: noteOwner, series: series || id, currentOwner: ownsNotes });
      let noteData = { notes: [], pairs: {} }, noteError = '';
      try { if (noteStore) noteData = noteStore.read(); } catch (error) { noteError = error.message; }
      const explicitPairs = window.StreamioReaderTools?.pairs([...(Array.isArray(book.spreads) ? book.spreads : []), ...(Array.isArray(noteData.pairs[id]) ? noteData.pairs[id] : [])], book.pageCount) || [];
      const pair = readerSettings.mode !== 'webtoon' ? explicitPairs.find(value => value.includes(page)) : null;
      const previousPage = (pair ? pair[0] : page) - 1;
      const nextPage = (pair ? pair[1] : page) + 1;
      let pairedLoaded = false;
      const original = book.pageDelivery === 'original-url' && sourceFromId(id) === PUBLIC_SOURCE;
      async function originalPage(number, pageSignal = signal) {
        const { url } = await api(`/manga/api/reader/books/${encodeURIComponent(id)}/page-source/${number}`, { signal: pageSignal });
        if (pageSignal.aborted || signal.aborted || token !== route) throw Object.assign(new Error('Navigation changed.'), { name: 'AbortError' });
        const src = originalTaddyImage(url, id, true);
        if (!src) throw new Error('This source returned an unsupported page.');
        return src;
      }
      let visibleOffset = params.has('noteOffset') && Number.isFinite(Number(params.get('noteOffset'))) ? Math.max(0, Math.min(1, Number(params.get('noteOffset')))) : savedPosition && Number.isFinite(savedPosition.offset) ? Math.max(0,Math.min(1,savedPosition.offset)) : 0;
      let visiblePage = page;
      const pageLabel = el('span', {text:`Page ${page} of ${book.pageCount}`});
      const previous = el('button', { type: 'button', class: 'button', text: 'Previous page', disabled: previousPage < 1, onclick: () => { if (token === route && previousPage >= 1) navigate(bookHash(id, previousPage, series)); } });
      const next = el('button', { type: 'button', class: 'button primary', text: 'Next page', disabled: nextPage > book.pageCount, onclick: () => { if (token === route && nextPage <= book.pageCount) navigate(bookHash(id, nextPage, series)); } });
      const pageInput = el('input', { type: 'number', value: String(page), min: '1', max: String(book.pageCount), step: '1', 'aria-label': 'Go to page' });
      const jump = el('form', { class: 'page-jump' }, pageInput, el('button', { type: 'submit', class: 'button', text: 'Go' }));
      jump.addEventListener('submit', (event) => {
        event.preventDefault();
        if (token !== route) return;
        const target = pageNumber(pageInput.value, 0);
        if (!target || target > book.pageCount) { say(`Choose a page from 1 to ${book.pageCount}.`); return; }
        navigate(bookHash(id, target, series));
      });
      const progress = el('p', { class: 'muted', role: 'status', 'aria-live': 'polite', text: 'Loading page…' });
      const retry = el('button', { type: 'button', class: 'button', text: 'Retry saving progress', hidden: true });
      let pageLoaded = false;
      let saving = false;
      let saveRevision = 0;
      let completed = restarting ? false : Boolean(book.completed);
      let completionConfirmed = completed, completionFailed = false;
      const finish = el('button', { type: 'button', class: 'button primary', disabled: true, text: completed ? 'Chapter finished' : 'Mark chapter finished' });
      const finishHint = el('p', { class: 'muted', text: 'Your place saves automatically. Finish after the last page.' });
      function refreshCompletion() {
        finish.disabled = completed || !pageLoaded || !(visiblePage === book.pageCount || (pair?.[1] === book.pageCount && pairedLoaded));
        finish.textContent = completionConfirmed ? 'Chapter finished' : completed ? completionFailed ? 'Finish not confirmed' : 'Finishing chapter…' : 'Mark chapter finished';
      }
      function confirmCompletion(error) {
        if (!error) completionConfirmed = completed;
        completionFailed = Boolean(error) && completed !== completionConfirmed;
        refreshCompletion();
      }
      finish.addEventListener('click', () => {
        if (token !== route || finish.disabled || !pageLoaded || !(visiblePage === book.pageCount || (pair?.[1] === book.pageCount && pairedLoaded))) return;
        completed = true; completionFailed = false; refreshCompletion();
        if (vertical) saveVertical(visiblePage, visibleOffset); else save();
      });
      const position = () => ({offset:visibleOffset,mode:readerSettings.mode,direction:readerSettings.direction,fit:readerSettings.fit});
      let choiceRoutePending = Boolean(chosen);
      const confirmedChoice = () => {
        if (!choiceRoutePending || token !== route) return;
        choiceRoutePending = false;
        const href = bookHash(id, visiblePage, series) + '&restore=1';
        if (embed) embed.replace(href.slice(1));
        else window.history?.replaceState(null, '', href);
      };
      const saveError = error => error.code === 'reader_save_uncertain' || !Number.isInteger(error.status)
        ? 'Save not confirmed. The library may have saved it. Retry, or reopen to choose your place.'
        : `Reading progress was not saved. ${error.message}`;
      function save() {
        if (token !== route || !pageLoaded) return;
        saving = true;
        retry.hidden = true;
        progress.textContent = 'Saving reading progress…';
        const revision = ++saveRevision;
        queueProgress(id, { page, completed, position:position() }, (error) => {
          if (token !== route || revision !== saveRevision) return;
          saving = false; confirmCompletion(error);
          progress.textContent = error ? saveError(error) : page === book.pageCount ? 'Reading progress saved. End of book.' : 'Reading progress saved.';
          retry.hidden = !error;
          if (!error) confirmedChoice();
        });
      }
      retry.addEventListener('click', () => { if (!saving) { if (vertical) saveVertical(visiblePage,visibleOffset); else save(); } });
      const image = el('img', {
        class: 'reader-page', alt: `${book.title}, page ${page}`, referrerpolicy: 'no-referrer',
        onload: () => { if (token !== route || pageLoaded) return; pageLoaded = true; refreshCompletion(); reload.hidden = true; if (!window.StreamioReaderPosition) save(); },
        onerror: () => { if (token !== route) return; pageLoaded = false; refreshCompletion(); progress.textContent = 'This page could not be loaded. Try loading it again.'; reload.hidden = false; },
      });
      const reload = el('button', { type: 'button', class: 'button', text: 'Reload page', hidden: true, onclick: () => { if (token === route) readerView(id, params); } });
      const vertical = readerSettings.mode === 'webtoon' && Boolean(window.StreamioWebtoon);
      const settingsStatus = el('p', { class: 'muted', role: 'status', text: 'Settings are remembered for this account on this device.' });
      const persistReaderSettings = () => {
        const stored = window.StreamioReaderSettings?.save(accountId, readerSettings);
        settingsStatus.textContent = stored ? 'Reader settings saved on this device.' : 'Settings apply now. Device storage is unavailable, so they will not survive a reload.';
      };
      const applyAppearance = () => {
        for (const key of ['theme', 'width', 'brightness', 'tap']) view.setAttribute(`data-reader-${key}`, readerSettings[key]);
      };
      const appearanceSelect = (key, label, options) => {
        const select = el('select', { 'aria-label': label }, options.map(([value, text]) => el('option', { value, text })));
        select.value = readerSettings[key];
        select.addEventListener('change', () => {
          if (token !== route || !options.some(([value]) => value === select.value)) return;
          readerSettings[key] = select.value; applyAppearance(); persistReaderSettings();
        });
        return el('label', { class: 'reader-setting' }, el('span', { text: label }), select);
      };
      if (!vertical) {
        if (original) originalPage(page).then(src => { if (token === route) image.src = src; }).catch(error => {
          if (token !== route || error.name === 'AbortError') return;
          progress.textContent = error.message;
          reload.hidden = false;
        });
        else image.src = `/manga/api/reader/books/${encodeURIComponent(id)}/pages/${page}?account=${encodeURIComponent(accountId || '')}`;
      }
      const direction = el('select', { 'aria-label': 'Reading direction' },
        el('option', { value: 'rtl', text: 'Right to left' }), el('option', { value: 'ltr', text: 'Left to right' }));
      if (!savedPosition && readerSettings.series !== series && (book.direction === 'ltr' || book.direction === 'rtl')) readerSettings.direction = book.direction;
      readerSettings.series = series;
      direction.value = readerSettings.direction;
      direction.addEventListener('change', () => { if (['rtl','ltr'].includes(direction.value)) { readerSettings.direction=direction.value; persistReaderSettings(); if(pageLoaded)save(); } });
      const fit = el('select', { 'aria-label': 'Page size' },
        el('option', { value: 'width', text: 'Fit width' }), el('option', { value: 'page', text: 'Fit page' }));
      fit.value = readerSettings.fit;
      let controls;
      const resize = () => {
        if (token !== route || signal.aborted) return;
        image.setAttribute('data-fit', readerSettings.fit);
        if (!controls?.getBoundingClientRect) return;
        const height = controls.getBoundingClientRect().height;
        const top = parseFloat(window.getComputedStyle?.(controls)?.top) || 0;
        if (Number.isFinite(height) && height > 0) {
          const space = Math.ceil(height + Math.max(0, top) + 32);
          image.style.setProperty('--reader-controls-space', `${space}px`);
          image.style.scrollMarginTop = `${space - 16}px`;
        }
      };
      // Fit-page restores the whole page below the sticky toolbar. Crop offsets
      // remain exact in fit-width/webtoon; observing size changes never scrolls.
      const alignFitPage = () => {
        if (token === route && !signal.aborted && readerSettings.fit === 'page' && image.complete && image.naturalWidth)
          image.scrollIntoView({ block: 'start', behavior: 'instant' });
      };
      fit.addEventListener('change', () => { if (['width', 'page'].includes(fit.value)) { readerSettings.fit = fit.value; resize(); alignFitPage(); persistReaderSettings(); if(pageLoaded)save(); } }); resize();
      image.addEventListener('click', event => {
        if (vertical || token !== route || !pageLoaded || readerSettings.tap !== 'on' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const rect = image.getBoundingClientRect();
        if (!rect.width || !Number.isFinite(event.clientX)) return;
        const ratio = (event.clientX - rect.left) / rect.width;
        if (ratio < 0 || ratio > 1 || (ratio >= 0.3 && ratio <= 0.7)) return;
        const forward = readerSettings.direction === 'rtl' ? ratio < 0.3 : ratio > 0.7;
        const target = forward ? nextPage : previousPage;
        if (target >= 1 && target <= book.pageCount) navigate(bookHash(id, target, series));
      });
      readerKeyboard = event => {
        if (vertical || token !== route || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
        const target = event.target;
        if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A', 'SUMMARY'].includes(target?.tagName) || target?.isContentEditable) return;
        const forward = readerSettings.direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
        const backward = readerSettings.direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
        if (event.key === forward && nextPage <= book.pageCount) { event.preventDefault(); navigate(bookHash(id, nextPage, series)); }
        if (event.key === backward && previousPage >= 1) { event.preventDefault(); navigate(bookHash(id, previousPage, series)); }
      };
      const mode = el('select', { 'aria-label': 'Reader layout' }, el('option',{value:'paged',text:'Paged reader'}), el('option',{value:'webtoon',text:'Vertical / webtoon'}));
      mode.value = vertical ? 'webtoon' : 'paged';
      mode.addEventListener('change', () => {
        if (token !== route || !['paged','webtoon'].includes(mode.value)) return;
        readerSettings.mode = mode.value;
        persistReaderSettings();
        if (vertical) saveVertical(visiblePage,visibleOffset); else save();
        const nextHash = bookHash(id,visiblePage,series) + '&restore=1';
        if (embed) { embed.replace(nextHash.slice(1)); return; }
        window.history?.replaceState(null,'',nextHash);
        const nextParams = new URLSearchParams(params);
        nextParams.set('page',String(visiblePage)); nextParams.set('restore','1');
        readerView(id,nextParams);
      });
      function saveVertical(visible, offset = 0) {
        if(token!==route)return;
        pageLoaded=true;visiblePage=visible;refreshCompletion();visibleOffset=Math.max(0,Math.min(1,Number(offset)||0));pageInput.value=String(visible);pageLabel.textContent=`Page ${visible} of ${book.pageCount}`;retry.hidden=true;saving=true;
        const revision=++saveRevision;
        queueProgress(id,{page:visible,completed,position:position()},error=>{if(token===route&&revision===saveRevision){saving=false;confirmCompletion(error);retry.hidden=!error;progress.textContent=error?saveError(error):`Page ${visible} of ${book.pageCount} · Reading progress saved.`;if(!error)confirmedChoice();}});
      }
      if (vertical) {
        progress.textContent = 'Scroll to read. Your exact position is saved automatically.';
        activeWebtoon = window.StreamioWebtoon.create({bookId:id,accountId,title:book.title,pageCount:book.pageCount,startPage:page,startOffset:visibleOffset,signal,
          ...(original ? { resolveImage: originalPage } : {}),
          onProgress:saveVertical,
          onError:error=>{if(token===route){progress.textContent=error.message;if(original)reload.hidden=false;}}});
      }
      let pageSurface = image;
      if (pair && !vertical) {
        pageLabel.textContent = `Pages ${pair[0]}–${pair[1]} of ${book.pageCount}`;
        const partnerPage = pair.find(number => number !== page);
        const partner = el('img', { class: 'reader-page', alt: `${book.title}, page ${partnerPage}`, referrerpolicy: 'no-referrer',
          onload: () => { if (token === route) { pairedLoaded = true; refreshCompletion(); } },
          onerror: () => { if (token === route) { pairedLoaded = false; refreshCompletion(); progress.textContent = 'The second spread page could not load. Reload or read it separately.'; reload.hidden = false; } } });
        pageSurface = el('div', { class: 'reader-spread', dir: readerSettings.direction, 'aria-label': `Two-page spread: pages ${pair.join(' and ')}` }, ...(page === pair[0] ? [image, partner] : [partner, image]));
        direction.addEventListener('change', () => pageSurface.setAttribute('dir', readerSettings.direction));
        if (original) originalPage(partnerPage).then(src => { if (token === route) partner.src = src; }).catch(error => { if (token === route) { progress.textContent = error.message; reload.hidden = false; } });
        else partner.src = `/manga/api/reader/books/${encodeURIComponent(id)}/pages/${partnerPage}?account=${encodeURIComponent(accountId || '')}`;
      }
      const noteStatus = el('p', { class: 'muted', role: 'status', text: noteError || 'Private labels stay in this browser for this account and series.' });
      const labelInput = el('textarea', { maxlength: '500', rows: '2', required: true, 'aria-label': 'Private note or panel label', placeholder: 'The reveal, the red umbrella, a thought to return to…' });
      const noteFilter = el('input', { type: 'search', maxlength: '100', 'aria-label': 'Find a panel by private label', placeholder: 'Find your saved panel label' });
      const noteList = el('ul', { class: 'private-panel-list' });
      const renderNotes = () => {
        noteList.replaceChildren(...noteData.notes.map((note, index) => ({ note, index })).filter(({ note }) => note.label.toLocaleLowerCase().includes(noteFilter.value.toLocaleLowerCase())).map(({ note, index }) =>
          el('li', {}, el('a', { href: `${bookHash(note.book, note.page, series)}&noteOffset=${note.offset}`, text: `${note.label} · Page ${note.page}${note.book !== id ? ' · Another chapter' : ''}` }),
            el('button', { class: 'button', type: 'button', 'aria-label': `Delete panel label: ${note.label}`, text: 'Delete', onclick: () => { try { noteData = noteStore.remove(index); renderNotes(); } catch (error) { noteStatus.textContent = error.message; } } }))));
      };
      noteFilter.addEventListener('input', renderNotes); renderNotes();
      const noteForm = el('form', { class: 'private-panel-form' }, labelInput, el('button', { class: 'button primary', type: 'submit', text: 'Pin note / label here' }));
      noteForm.addEventListener('submit', event => { event.preventDefault(); if (!pageLoaded || !noteStore) return; try { noteData = noteStore.add(id, visiblePage, visibleOffset, labelInput.value); labelInput.value = ''; noteStatus.textContent = `Private label pinned to page ${visiblePage}.`; renderNotes(); } catch (error) { noteStatus.textContent = error.message; } });
      const pairAction = el('button', { class: 'button', type: 'button', disabled: vertical || (!pair && page >= book.pageCount), text: pair ? 'Unmark my page pair' : 'Pair this page with the next page', onclick: () => {
        try { if (!noteStore) throw new Error('Private page pairs require browser storage.'); noteStore.pair(id, pair ? pair[0] : page, book.pageCount); readerView(id, params); } catch (error) { noteStatus.textContent = error.message; }
      } });
      if (pair && window.StreamioReaderTools.pairs(book.spreads, book.pageCount).some(value => value[0] === pair[0])) { pairAction.disabled = true; pairAction.textContent = 'Source-declared page pair'; }
      const privateTools = noteStore ? el('details', { class: 'reader-private-tools' }, el('summary', { text: 'Private notes & panel finder' }), noteForm, noteFilter, noteList, pairAction,
        el('p', { class: 'muted', text: 'Two-page spreads use declared pairs or pairs you explicitly mark. Other pages stay single.' }), noteStatus) : null;
      const paceKey = `${noteOwner}:${series || id}`;
      const pace = readingPace.get(paceKey) || { seconds: 0, pages: 0 };
      const paceStatus = el('p', { class: 'muted', text: pace.pages ? `About ${Math.ceil((book.pageCount - page + 1) * pace.seconds / pace.pages / 60)} min left in this chapter at your measured pace.` : 'Read a page for at least 10 seconds to estimate chapter time.' });
      let elapsed = 0; const pacedPages = new Set();
      const paceTimer = window.setInterval(() => { if (pageLoaded && !document.hidden && document.hasFocus?.() !== false) { elapsed++; pacedPages.add(visiblePage); if (pair && pairedLoaded) pair.forEach(number => pacedPages.add(number)); } }, 1000);
      signal.addEventListener('abort', () => { window.clearInterval(paceTimer); if (elapsed >= 10 && elapsed <= 1800) readingPace.set(paceKey, { seconds: pace.seconds + elapsed, pages: pace.pages + pacedPages.size }); }, { once: true });
      const chapters = el('nav', { class: 'chapter-navigation', 'aria-label': 'Chapter navigation' },
        series ? el('a', { class: 'button', href: booksHash(series), text: 'Chapters & books' }) : null);
      const settings = el('details', { class: 'reader-settings' }, el('summary', { text: 'Reader settings' }),
        el('div', { class: 'reader-settings-grid' },
          el('label', { class: 'reader-setting' }, el('span', { text: 'Layout' }), mode),
          vertical ? null : el('label', { class: 'reader-setting' }, el('span', { text: 'Reading direction' }), direction),
          vertical ? null : el('label', { class: 'reader-setting' }, el('span', { text: 'Page size' }), fit),
          appearanceSelect('theme', 'Reader background', [['dark', 'Dark'], ['paper', 'Paper'], ['sepia', 'Sepia']]),
          appearanceSelect('width', 'Reading width', [['comfortable', 'Comfortable'], ['wide', 'Wide'], ['full', 'Full width']]),
          appearanceSelect('brightness', 'Page brightness', [['80', 'Dim'], ['100', 'Original'], ['120', 'Bright']]),
          vertical ? null : appearanceSelect('tap', 'Tap edges to turn pages', [['off', 'Off'], ['on', 'On']])),
        settingsStatus,
        el('p', { class: 'muted', text: 'Your chapter, page and position are saved to your account. Device appearance settings are separate. Arrow keys follow your reading direction; optional taps use the outer page edges.' }));
      controls = el('div', { class: 'reader-controls' }, vertical ? null : previous, pageLabel, vertical ? null : next, jump);
      show(token,
        el('a', { class: 'detail-back', href: series ? booksHash(series) : '#/files', text: 'Close reader' }),
        el('h2', { dir: 'auto', text: book.title }),
        controls,
        settings, privateTools, paceStatus,
        progress, retry, vertical && !original ? null : reload, vertical ? activeWebtoon.element : pageSurface,
        vertical ? null : el('nav', { class: 'reader-bottom', 'aria-label': 'Page navigation' },
          el('button', { class: 'button', type: 'button', text: 'Previous page', disabled: previousPage < 1, onclick: () => { if (token === route && previousPage >= 1) navigate(bookHash(id, previousPage, series)); } }),
          el('span', { class: 'muted', text: `${page} / ${book.pageCount}` }),
          el('button', { class: 'button primary', type: 'button', text: 'Next page', disabled: nextPage > book.pageCount, onclick: () => { if (token === route && nextPage <= book.pageCount) navigate(bookHash(id, nextPage, series)); } })),
        el('section', { class: 'reader-finish', 'aria-label': 'Finish and continue' }, el('h3', { text: 'Finish & continue' }), finishHint, finish, chapters),
        canDownload(book) ? downloadButton(book, 'Download this chapter') : null,
        original ? el('details', { class: 'reader-credits' },
          el('summary', { text: 'Credits & source permissions' }),
          el('div', { class: 'source-reader-credit' },
            el('p', { class: 'muted', dir: 'auto', text: book.attribution || 'Shared public feed' }),
            el('div', { class: 'source-links' },
              TADDY_FEED_URL.test(book.sourceUrl || '') ? sourceLink(book.sourceUrl, 'Original feed ↗') : null,
              sourceLink(TADDY_RIGHTS, 'Display permissions ↗'), sourceLink(TADDY_POLICY, 'Taddy policy ↗'), ...creatorLinks(book.creators)))) : null,
        book.attribution && !original ? el('details', { class: 'reader-credits' },
          el('summary', { text: ['mangadex-en', 'mangadex-ar'].includes(book.source) ? 'Credits & reading conditions' : 'Credits & license' }),
          el('p', { text: book.attribution }),
          ...(Array.isArray(book.groups) ? book.groups.filter(group => /^https:\/\/mangadex\.org\/group\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(group?.url || '')).map(group =>
            el('a', { href: group.url, target: '_blank', rel: 'noopener noreferrer', text: group.name || 'Translation group' })) : []),
          book.policyUrl === 'https://api.mangadex.org/docs/' ? el('p', {},
            el('a', { href: book.policyUrl, target: '_blank', rel: 'noopener noreferrer', text: 'MangaDex reading conditions' })) : null,
          allowedUrl(book.sourceUrl) ? el('a', { href: book.sourceUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Original comic' }) : null,
          ' · ',
          allowedUrl(book.licenseUrl) ? el('a', { href: book.licenseUrl, target: '_blank', rel: 'noopener noreferrer', text: book.license || 'License' }) : null) : null,
      );
      view.setAttribute('data-reader', 'true');
      applyAppearance();
      if (!vertical) {
        resize();
        if (typeof window.ResizeObserver === 'function') {
          const fitObserver = new window.ResizeObserver(resize);
          fitObserver.observe(controls);
          signal.addEventListener('abort', () => fitObserver.disconnect(), { once: true });
        }
      }
      view.focus({ preventScroll: true });
      view.scrollIntoView({ block: 'start', behavior: 'instant' });
      if (vertical) activeWebtoon?.start?.();
      else if (window.StreamioReaderPosition) {
        activePosition=window.StreamioReaderPosition.track({image,startOffset:visibleOffset,signal,
          onPosition:offset=>{if(token===route){pageLoaded=true;refreshCompletion();visibleOffset=offset;save();}}});
        activePosition.start();
      }
      if (!vertical) {
        if (image.complete && image.naturalWidth) alignFitPage();
        else {
          let aligned = false;
          image.addEventListener('load', () => { if (!aligned) { aligned = true; alignFitPage(); } }, { once: true, signal });
        }
      }
      api(`/manga/api/reader/books/${encodeURIComponent(id)}/neighbors`, { signal }).then(neighbors => {
        if (token !== route) return;
        for (const key of ['previous', 'next']) {
          const sibling = neighbors[key];
          if (!sibling || !readerIdPattern.test(sibling.id) || sibling.id === id || (sibling.seriesId && sibling.seriesId !== series)) continue;
          if (key === 'next' && pace.pages) {
            const showNextEstimate = nextBook => { if (token === route && Number.isSafeInteger(nextBook.pageCount) && nextBook.pageCount > 0) paceStatus.textContent += ` Next chapter: about ${Math.ceil(nextBook.pageCount * pace.seconds / pace.pages / 60)} min.`; };
            if (Number.isSafeInteger(sibling.pageCount)) showNextEstimate(sibling);
            else api(`/manga/api/reader/books/${encodeURIComponent(sibling.id)}`, { signal }).then(showNextEstimate).catch(() => { /* No guessed estimate when the next chapter cannot be read. */ });
          }
          const chapterLink = el('a', { class: 'button', href: bookHash(sibling.id, null, series), text: key === 'next' ? 'Next chapter / book' : `Previous chapter / book: ${sibling.title}` });
          chapters.append(chapterLink);
          if (key === 'next') chapters.append(el('button', { class: 'button', type: 'button', text: 'Reveal next chapter title', onclick: event => { if (token !== route) return; chapterLink.textContent = `Next chapter / book: ${sibling.title}`; event.currentTarget.hidden = true; } }));
        }
      }).catch(() => { /* The chapter list remains available when neighbors are unavailable. */ });
      document.title = `${book.title} · Page ${page} · Manga`;
      say(`Page ${page} of ${book.pageCount}.`);
    } catch (error) { showError(token, error, () => readerView(id, params)); }
  }

  function router() {
    if (!initialized) return;
    preferenceStatus.textContent = '';
    const hash = window.location.hash.replace(/^#/, '') || '/';
    const [path, qs = ''] = hash.split('?');
    const params = new URLSearchParams(qs);
    const discovery = path === '/discover' || path === '/search';
    form.hidden = !discovery;
    if (intro) intro.hidden = !discovery;
    sourceInfo.hidden = !discovery;
    document.title = 'Manga · Sahilo';
    const titleMatch = /^\/title\/((?:al-\d{1,9}|mu-[1-9][0-9]{0,18}))$/.exec(path);
    if (titleMatch) return title(titleMatch[1], params);
    if (path === '/search') return search(params);
    if (path === '/library') return libraryView();
    if (path === '/downloads') return downloadsView();
    if (path === '/sources') return sourcesView();
    if (path === '/publisher') return publisherView(params);
    if (path === '/' || path === '/files') return filesView(params);
    const seriesMatch = /^\/files\/series\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(path);
    if (seriesMatch) return booksView(seriesMatch[1], params);
    const resumeMatch = /^\/resume\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(path);
    if (resumeMatch) return resumeSeries(resumeMatch[1]);
    const bookMatch = /^\/read\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(path);
    if (bookMatch) return readerView(bookMatch[1], params);
    if (path === '/requests') return requestsView(params);
    return discover(params);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (initialized) { if (optionsPanel) optionsPanel.open = false; navigate(searchHash(selectedSource, currentValues())); }
  });
  for (const control of [queryInput, genreSelect, sortSelect, kindSelect, publicationSelect, defaultSource]) {
    control.addEventListener('input', () => { controlRevision++; });
    control.addEventListener('change', () => { controlRevision++; updateFilterLabel(); });
  }
  sourceSelect.addEventListener('change', () => {
    if (initialized && providerFor(sourceSelect.value)) navigate(searchHash(sourceSelect.value, defaultsFor(sourceSelect.value)));
  });
  document.getElementById('clear-filters')?.addEventListener('click', () => {
    renderControls(selectedSource, { ...normalizeDefaults(selectedSource, providerFor(selectedSource).defaults), query: queryInput.value });
  });
  saveDefaults.addEventListener('click', () => persistDefaults());
  resetDefaults.addEventListener('click', () => persistDefaults(true));
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== 'streamio-account') return;
    try { if (window.localStorage.getItem('streamio-account') === accountId) return; } catch { /* Fail closed. */ }
    if (accountId) stopAccess('account_changed', 'Your signed-in account changed. Reopen Manga.');
  });
  window.addEventListener('hashchange', router);
  window.addEventListener('keydown', event => readerKeyboard?.(event));
  (async () => {
    try {
      session = await api('/manga/api/session');
      if (/^[a-f0-9]{64}$/.test(session.accountId || '')) accountId = session.accountId;
      else if (embed) throw stopAccess('account_changed', 'Account identity unavailable. Reopen Manga.');
      Object.assign(readerSettings, window.StreamioReaderSettings?.load(accountId) || {});
      if (window.StreamioDownloads && /^[a-f0-9]{64}$/.test(session.downloadScope || '')) downloadStore = window.StreamioDownloads.create(session.downloadScope);
      sourceSelect.replaceChildren(...(session.providers || []).map((provider) => el('option', { value: provider.id, text: provider.name })));
      try {
        preferences = await api('/manga/api/preferences');
      } catch (error) {
        preferenceStatus.textContent = `Saved defaults could not be loaded. ${error.message}`;
      }
      if (accessStopped) return;
      renderControls(startingSource(), defaultsFor(startingSource()));
      initialized = true;
      if (embed && !embed.initialized(accountId)) { stopAccess('account_changed', 'Your signed-in account changed. Reopen Manga.'); return; }
      const notice = preferenceStatus.textContent;
      router();
      if (notice) preferenceStatus.textContent = notice;
    } catch (error) {
      if (!accessStopped) showError(start().token, error, () => window.location.reload());
    }
  })();
})();
