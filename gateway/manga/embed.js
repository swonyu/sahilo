// Same-origin bridge for the existing reader. Standalone Manga keeps its own navigation.
'use strict';
(() => {
  if (new URLSearchParams(window.location.search).get('embed') !== '1' || window.parent === window) return;
  const origin = window.location.origin;
  const channel = 'streamio:manga';
  const parent = window.parent;
  let initializedAccount = null;
  let expectedAccount = null;
  const ready = () => {
    if (!initializedAccount) return;
    if (expectedAccount && expectedAccount !== initializedAccount) { send('account-changed'); return; }
    send('ready', { accountId: initializedAccount });
  };
  const initialized = accountId => {
    if (!/^[a-f0-9]{64}$/.test(accountId || '')) return false;
    initializedAccount = accountId; ready();
    return !expectedAccount || expectedAccount === accountId;
  };
  const canonicalRoute = value => {
    if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('/') || value.startsWith('//') || /[^\x20-\x7e\x80-\uffff]|\\/.test(value)) return null;
    const url = new URL('https://reader.invalid/');
    url.hash = value;
    return url.hash.slice(1).length <= 4096 ? url.hash.slice(1) : null;
  };
  const send = (type, fields = {}) => parent.postMessage({ channel, version: 2, type, ...fields }, origin);
  const restore = route => {
    const hash = '#' + route;
    if (window.location.hash === hash) { window.dispatchEvent(new Event('hashchange')); return; }
    window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
    window.dispatchEvent(new Event('hashchange'));
  };
  const command = type => {
    if (['home', 'account', 'auth-required', 'account-changed'].includes(type)) send(type);
  };
  const routeCommand = (type, route) => {
    const valid = canonicalRoute(route);
    if (valid !== null) send(type, { route: valid });
  };
  const navigate = route => routeCommand('navigate', route);
  const replace = route => routeCommand('replace', route);
  const download = (url, filename, accountId) => {
    if (!initializedAccount || initializedAccount !== expectedAccount || accountId !== initializedAccount ||
        typeof url !== 'string' || !url.startsWith('blob:' + origin + '/') ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(url.slice(('blob:' + origin + '/').length)) ||
        typeof filename !== 'string' || !/^[a-z0-9][a-z0-9 _-]{0,119}\.(?:cbz|zip)$/i.test(filename)) return false;
    send('download', { url, filename, accountId });
    return true;
  };
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.origin !== origin || event.source !== parent || !data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.channel !== channel || data.version !== 2) return;
    if (data.type === 'connect' && Object.keys(data).length === 4 && /^[a-f0-9]{64}$/.test(data.accountId || '')) { expectedAccount = data.accountId; ready(); return; }
    if (Object.keys(data).length !== 4 || data.type !== 'restore' || !initializedAccount || expectedAccount !== initializedAccount) return;
    const route = canonicalRoute(data.route);
    if (route !== null) restore(route);
  });
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const anchor = event.target?.closest?.('a[href]');
    if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    const href = anchor.getAttribute('href');
    if (href === '/' || href === '/account') {
      event.preventDefault(); command(href === '/' ? 'home' : 'account');
    } else if (href?.startsWith('#/')) {
      event.preventDefault(); navigate(href.slice(1));
    } else if (href === '#main') {
      event.preventDefault();
      const main = document.getElementById('main');
      main?.setAttribute('tabindex', '-1'); main?.focus(); main?.scrollIntoView();
    }
  });
  document.documentElement.classList.add('embedded');
  window.streamioMangaEmbed = Object.freeze({ navigate, replace, command, initialized, download });
  restore(canonicalRoute(window.location.hash.slice(1)) || '/');
})();
