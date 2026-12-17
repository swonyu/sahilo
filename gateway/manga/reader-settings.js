'use strict';
// Device preferences only. Reading progress remains in the account-scoped server store.
(() => {
  const defaults = Object.freeze({ mode: 'paged', direction: 'ltr', fit: 'width', theme: 'dark', width: 'comfortable', brightness: '100', tap: 'off' });
  const choices = { mode: ['paged', 'webtoon'], direction: ['ltr', 'rtl'], fit: ['width', 'page'], theme: ['dark', 'paper', 'sepia'], width: ['comfortable', 'wide', 'full'], brightness: ['80', '100', '120'], tap: ['off', 'on'] };
  const normalize = value => Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, choices[key].includes(value?.[key]) ? value[key] : fallback]));
  const key = account => /^[a-f0-9]{64}$/.test(account || '') ? `streamio:manga:reader-settings:v1:${account}` : null;
  window.StreamioReaderSettings = Object.freeze({ defaults, normalize,
    load(account) {
      const id = key(account);
      if (!id) return { ...defaults };
      try { return normalize(JSON.parse(window.localStorage.getItem(id))); } catch { return { ...defaults }; }
    },
    save(account, value) {
      const id = key(account);
      if (!id) return false;
      try { window.localStorage.setItem(id, JSON.stringify(normalize(value))); return true; } catch { return false; }
    },
  });
})();
