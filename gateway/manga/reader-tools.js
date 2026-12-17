'use strict';
// Private labels and explicitly declared page pairs. Never infer a spread from page parity.
(function(root) {
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
  const pairs = (values, count) => {
    const occupied = new Set();
    return (Array.isArray(values) ? values : []).slice(0, 10000).map(value => Array.isArray(value) ? value : value?.pages).filter(value => {
      if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isSafeInteger) || value[0] < 1 || value[1] !== value[0] + 1 || value[1] > count || value.some(page => occupied.has(page))) return false;
      value.forEach(page => occupied.add(page)); return true;
    });
  };
  function create({ storage, owner, series, currentOwner }) {
    const check = () => { if (!/^[a-f0-9]{64}$/.test(owner || '') || !validId(series) || currentOwner() !== owner) throw new Error('Reopen Manga before using private labels.'); };
    const key = `streamio:manga:private-labels:v1:${owner}:${series}`;
    const read = () => {
      check(); const raw = storage.getItem(key); check();
      if (!raw) return { notes: [], pairs: {} };
      if (raw.length > 120000) throw new Error('Private labels could not be read.');
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.notes) || data.notes.length > 100 || !data.pairs || typeof data.pairs !== 'object' || Array.isArray(data.pairs) || Object.keys(data.pairs).length > 500 || data.notes.some(note => !note || !validId(note.book) || typeof note.label !== 'string' || note.label.length > 500 || !Number.isSafeInteger(note.page) || note.page < 1 || note.page > 100000 || !Number.isFinite(note.offset) || note.offset < 0 || note.offset > 1)) throw new Error('Private labels could not be read.');
      return data;
    };
    const write = data => { check(); const raw = JSON.stringify(data); if (raw.length > 120000) throw new Error('Private storage is full for this series.'); storage.setItem(key, raw); return data; };
    return { read,
      add(book, page, offset, label) {
        label = String(label).trim();
        if (!validId(book) || !Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isFinite(offset) || offset < 0 || offset > 1 || !label || label.length > 500) throw new Error('Choose a valid page and a label up to 500 characters.');
        const data = read(); if (data.notes.length >= 100) throw new Error('Remove a label before saving another; this series has 100 labels.');
        data.notes.push({ book, page, offset, label }); return write(data);
      },
      remove(index) { const data = read(); data.notes.splice(index, 1); return write(data); },
      pair(book, page, count) {
        if (!validId(book) || !pairs([[page, page + 1]], count).length) throw new Error('Choose two adjacent pages in this chapter.');
        const data = read(), previous = pairs(data.pairs[book], count);
        data.pairs[book] = previous.some(pair => pair[0] === page) ? previous.filter(pair => pair[0] !== page) : pairs([[page, page + 1], ...previous], count);
        return write(data);
      },
    };
  }
  const api = { create, pairs };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StreamioReaderTools = api;
})(typeof window === 'object' ? window : globalThis);
