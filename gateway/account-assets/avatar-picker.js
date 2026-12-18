(() => {
  'use strict';
  const commonsLicenses = new Map([['CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/'],
    ...['2.0', '2.5', '3.0', '4.0'].flatMap(version => ['BY', 'BY-SA'].map(kind =>
      [`CC ${kind} ${version}`, `https://creativecommons.org/licenses/${kind.toLowerCase()}/${version}/`]))]);
  const plainCredit = (value, maximum) => typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[^\x20-\x7e\x80-\uffff]|[<>]/.test(value);
  function commonsFileUrl(value) {
    if (typeof value !== 'string' || value.length > 2048) return false;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'commons.wikimedia.org' && !url.port && !url.username && !url.password &&
        !url.search && !url.hash && /^\/wiki\/File:.+/.test(url.pathname) && plainCredit(decodeURIComponent(url.pathname.slice(11)), 1800);
    } catch { return false; }
  }
  const roots = document.querySelectorAll('[data-avatar-picker]');
  roots.forEach(root => {
    const search = root.querySelector('[data-avatar-search]');
    const collection = root.querySelector('[data-avatar-collection]');
    const grid = root.querySelector('[data-avatar-grid]');
    const status = root.querySelector('[data-avatar-status]');
    const value = root.querySelector('[data-avatar-value]');
    const preview = root.querySelector('[data-avatar-preview]');
    const selectedName = root.querySelector('[data-avatar-name]');
    const selectedCredit = root.querySelector('[data-avatar-credit]');
    const previous = root.querySelector('[data-avatar-prev]');
    const next = root.querySelector('[data-avatar-next]');
    const pageLabel = root.querySelector('[data-avatar-page]');
    const retry = root.querySelector('[data-avatar-retry]');
    let category = 'all';
    let page = 1;
    let pages = 1;
    let controller;
    let version = 0;
    let debounce;
    let loaded = false;

    function picture(item) {
      let element;
      if (item.sprite && ['classic', 'anime'].includes(item.sprite.set) && Number.isInteger(item.sprite.index) && item.sprite.index >= 0 && item.sprite.index < 16) {
        element = document.createElement('span');
        element.className = 'account-sprite avatar-sprite';
        element.style.backgroundImage = 'url(/account-assets/avatars-' + item.sprite.set + '.png)';
        element.style.backgroundPosition = (item.sprite.index % 4 * 100 / 3) + '% ' + (Math.floor(item.sprite.index / 4) * 100 / 3) + '%';
      } else {
        element = document.createElement('img');
        element.className = 'account-sprite avatar-image' + (item.category === 'games' ? ' avatar-contain' : '');
        if (typeof item.image === 'string' && /^\/account\/avatar-image\/[a-z0-9-]+$/.test(item.image)) element.src = item.image;
        element.alt = '';
        element.loading = 'lazy';
        element.decoding = 'async';
        element.width = 80;
        element.height = 80;
      }
      element.setAttribute('aria-hidden', 'true');
      return element;
    }

    function credit(item, compact = false) {
      const value = item.credit;
      if (value?.provider === 'Wikimedia Commons') {
        if (!commonsFileUrl(value.sourceUrl) || !plainCredit(value.creator, 300) || !plainCredit(value.attribution, 1200) ||
            !plainCredit(value.modifications, 300) || !commonsLicenses.has(value.license) || commonsLicenses.get(value.license) !== value.licenseUrl) return null;
        const wrapper = document.createElement('span');
        wrapper.className = 'avatar-commons-credit';
        for (const text of ['Photo: ' + value.creator, value.attribution]) {
          const line = document.createElement('span'); line.textContent = text; wrapper.append(line);
        }
        for (const [url, label] of [[value.sourceUrl, 'Wikimedia Commons source'], [value.licenseUrl, value.license]]) {
          const link = document.createElement('a'); link.href = url; link.textContent = label;
          link.target = '_blank'; link.rel = 'noopener noreferrer'; wrapper.append(link);
        }
        const changes = document.createElement('span'); changes.textContent = value.modifications; wrapper.append(changes);
        if (compact) {
          const details = document.createElement('details'); details.className = 'avatar-credit-disclosure';
          const summary = document.createElement('summary'); summary.textContent = 'Photo credits';
          summary.setAttribute('aria-label', 'Photo credits for ' + item.name);
          details.append(summary, wrapper);
          return details;
        }
        return wrapper;
      }
      if (value?.provider !== 'TVmaze' || !/^https:\/\/www\.tvmaze\.com\/(?:shows|characters)\/[1-9][0-9]*\/[a-z0-9-]+$/.test(value.sourceUrl)) return null;
      const link = document.createElement('a');
      link.href = value.sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'avatar-source-credit';
      link.textContent = 'Image via TVmaze';
      link.setAttribute('aria-label', item.name + ' image via TVmaze (opens in a new tab)');
      return link;
    }

    function select(item, button) {
      value.value = item.id;
      selectedName.textContent = item.name;
      preview.replaceChildren(picture(item));
      const source = credit(item, true);
      selectedCredit?.replaceChildren(...(source ? [source] : []));
      grid.querySelectorAll('[aria-pressed]').forEach(choice => choice.setAttribute('aria-pressed', String(choice === button)));
      status.textContent = item.name + ' selected. Save to apply.';
    }

    async function load(focusGrid = false) {
      loaded = true;
      controller?.abort();
      controller = new AbortController();
      const current = ++version;
      const query = new URLSearchParams({ q: search.value.trim(), category, collection: collection.value, page: String(page) });
      root.setAttribute('aria-busy', 'true');
      status.textContent = 'Loading pictures…';
      retry.hidden = true;
      previous.disabled = true;
      next.disabled = true;
      try {
        const response = await fetch('/account/avatars.json?' + query, {
          credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', 'X-Streamio-Avatar-Credits': 'commons-v1' }, signal: controller.signal
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (current !== version) return;
        if (!Array.isArray(data.items) || data.items.length > 36 || !Array.isArray(data.collections)) throw Error();
        page = data.page;
        pages = data.pages;
        const selectedCollection = collection.value;
        const options = [new Option('All collections', ''), ...data.collections.map(item => new Option(item.name, item.name))];
        collection.replaceChildren(...options);
        collection.value = selectedCollection;
        const fragment = document.createDocumentFragment();
        data.items.forEach(item => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'avatar-choice';
          button.setAttribute('aria-label', item.name + ' · ' + item.collection);
          button.setAttribute('aria-pressed', String(item.id === value.value));
          const label = document.createElement('span');
          label.className = 'avatar-choice-name';
          label.textContent = item.name;
          button.append(picture(item), label);
          button.addEventListener('click', () => select(item, button));
          const source = credit(item, true);
          if (source) {
            const entry = document.createElement('div');
            entry.className = 'avatar-choice-entry';
            entry.append(button, source);
            fragment.append(entry);
          } else fragment.append(button);
        });
        grid.replaceChildren(fragment);
        status.textContent = data.total ? data.total.toLocaleString() + (data.total === 1 ? ' picture' : ' pictures') : 'No pictures found.';
        pageLabel.textContent = data.total ? 'Page ' + page + ' of ' + pages : '0 results';
        previous.disabled = page <= 1;
        next.disabled = page >= pages || data.total === 0;
        if (focusGrid) grid.querySelector('button')?.focus({ preventScroll: true });
      } catch (error) {
        if (error.name === 'AbortError' || current !== version) return;
        grid.replaceChildren();
        status.textContent = 'Could not load pictures.';
        pageLabel.textContent = '';
        retry.hidden = false;
      } finally {
        if (current === version) root.removeAttribute('aria-busy');
      }
    }

    search.addEventListener('input', () => {
      clearTimeout(debounce);
      // Invalidate in-flight results immediately, before the next debounced request.
      controller?.abort();
      version++;
      debounce = setTimeout(() => { page = 1; load(); }, 180);
    });
    search.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(debounce);
        page = 1;
        load();
      }
    });
    collection.addEventListener('change', () => { page = 1; load(); });
    root.querySelectorAll('[data-avatar-category]').forEach(button => button.addEventListener('click', () => {
      category = button.dataset.avatarCategory;
      page = 1;
      collection.value = '';
      root.querySelectorAll('[data-avatar-category]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      load();
    }));
    previous.addEventListener('click', () => { if (page > 1) { page--; load(true); } });
    next.addEventListener('click', () => { if (page < pages) { page++; load(true); } });
    retry.addEventListener('click', () => load());
    window.addEventListener('pagehide', () => { controller?.abort(); clearTimeout(debounce); });
    const disclosure = root.closest('details');
    if (disclosure && !disclosure.open) disclosure.addEventListener('toggle', () => { if (disclosure.open && !loaded) load(); });
    else load();
  });
})();
