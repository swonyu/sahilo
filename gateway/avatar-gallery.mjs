import express from 'express';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAvatar, avatarFile, publicAvatar, searchAvatars, validCatalogAvatar } from './avatar-catalog.mjs';
import { readAvatarAvailability, avatarAvailable, unavailableAvatar } from './avatar-availability.mjs';

const avatarAssetsRoot = fileURLToPath(new URL('./account-assets/', import.meta.url));

const escape = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pickerAsset = extension => '/account-assets/avatar-picker.' + extension + '?v=' +
  createHash('sha256').update(readFileSync(new URL('./account-assets/avatar-picker.' + extension, import.meta.url))).digest('hex');
export const avatarAssetTags = '<link rel="stylesheet" href="' + pickerAsset('css') + '"><script defer src="' + pickerAsset('js') + '"></script>';

function avatarCreditMarkup(item) {
  const credit = item.credit;
  if (!credit) return '';
  const link = (url, label) => '<a href="' + escape(url) + '" target="_blank" rel="noopener noreferrer">' + escape(label) + '</a>';
  if (credit.provider === 'TVmaze') return link(credit.sourceUrl, 'Image via TVmaze');
  return '<details class="avatar-credit-disclosure"><summary aria-label="Photo credits for ' + escape(item.name) + '">Photo credits</summary>' +
    '<span class="avatar-commons-credit"><span>Photo: ' + escape(credit.creator) + '</span><span>' + escape(credit.attribution) + '</span>' +
    link(credit.sourceUrl, 'Wikimedia Commons source') + link(credit.licenseUrl, credit.license) + '<span>' + escape(credit.modifications) + '</span></span></details>';
}

export function avatarImageMarkup(value, className = 'account-sprite') {
  const item = getAvatar(value);
  if (!item) return '';
  if (item.sprite) {
    const { set, index } = item.sprite;
    return '<span class="' + escape(className) + ' avatar-sprite" role="img" aria-label="' + escape(item.name) + '" style="background-image:url(/account-assets/avatars-' + set + '.png);background-position:' +
      (index % 4 * 100 / 3) + '% ' + (Math.floor(index / 4) * 100 / 3) + '%"></span>';
  }
  return '<img class="' + escape(className) + ' avatar-image' + (item.category === 'games' ? ' avatar-contain' : '') + '" src="' +
    escape(publicAvatar(item).image) + '" alt="' + escape(item.name) + '" width="72" height="72" loading="lazy" decoding="async">';
}

export function avatarPickerMarkup(selected = 'classic-0') {
  const item = getAvatar(selected) || getAvatar('classic-0');
  return '<section class="avatar-picker" data-avatar-picker aria-label="Profile pictures">' +
    '<input type="hidden" name="avatar" value="' + escape(item.id) + '" data-avatar-value>' +
    '<div class="avatar-selection"><span data-avatar-preview>' + avatarImageMarkup(item.id) + '</span>' +
    '<div><span class="avatar-overline">Selected</span><strong data-avatar-name>' + escape(item.name) + '</strong>' +
    '<div data-avatar-credit>' + avatarCreditMarkup(item) + '</div></div></div>' +
    '<div class="avatar-search-row"><label class="avatar-search-label">Search pictures<input type="search" placeholder="Search names" maxlength="100" autocomplete="off" data-avatar-search></label>' +
    '<label>Collection<select data-avatar-collection aria-label="Picture collection"><option value="">All collections</option></select></label></div>' +
    '<div class="avatar-filters" role="group" aria-label="Picture category">' +
    [['all', 'All'], ['anime', 'Anime'], ['games', 'Games'], ['tv', 'TV Shows'], ['characters', 'Characters'], ['celebrities', 'Celebrities'], ['originals', 'Originals']].map(([id, label]) =>
      '<button type="button" data-avatar-category="' + id + '" aria-pressed="' + (id === 'all') + '">' + label + '</button>').join('') + '</div>' +
    '<p class="avatar-status" role="status" aria-live="polite" data-avatar-status>Loading pictures…</p>' +
    '<div class="avatar-grid" data-avatar-grid aria-label="Picture choices"></div>' +
    '<button class="avatar-retry" type="button" data-avatar-retry hidden>Try again</button>' +
    '<nav class="avatar-pagination" aria-label="Picture pages"><button type="button" data-avatar-prev disabled>Previous</button>' +
    '<span data-avatar-page>Page 1</span><button type="button" data-avatar-next disabled>Next</button></nav>' +
    '<p class="avatar-credit-note">TVmaze metadata: <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>. ' +
    'Images supplied via TVmaze; artwork rights remain with their respective owners.</p>' +
    '<noscript><p>Enable JavaScript to browse pictures. Your selected picture will be kept.</p></noscript></section>';
}

const ownPage = (account, username, { saved = false, message = '' } = {}) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark">' +
  '<title>Profile picture · Sahilo</title>' + avatarAssetTags + '</head><body class="avatar-page"><main class="avatar-page-main">' +
  '<header class="avatar-page-header"><a href="/" class="avatar-brand">Sahilo</a><a href="/account">Account</a></header><h1>Profile picture</h1>' +
  (saved ? '<p class="avatar-notice" role="status">Picture saved.</p>' : '') +
  (message ? '<p class="avatar-notice error" role="alert">' + escape(message) + '</p>' : '') +
  '<form method="post" action="/account/pictures"><input type="hidden" name="revision" value="' + escape(account.revision) + '">' +
  '<input type="hidden" name="previous" value="' + escape(account.avatar || '') + '">' +
  '<div class="avatar-page-actions avatar-sticky-actions"><button type="submit" class="avatar-save">Save picture</button><a href="/">Cancel</a></div>' +
  avatarPickerMarkup(validCatalogAvatar(account.avatar) ? account.avatar : 'classic-0') + '</form></main></body></html>';

const pageHeaders = res => res.set({
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
});

export function mountAvatarGallery(app, { requireAuth, originCheck, store }) {
  app.get('/account/avatars.json', requireAuth, (req, res) => {
    const withdrawals = readAvatarAvailability(store.filename);
    if (withdrawals === null) return res.status(503).set('Cache-Control', 'no-store').json({ message: 'Pictures are unavailable. Try again later.' });
    res.vary('X-Streamio-Avatar-Credits').set('Cache-Control', 'no-store').json(searchAvatars(req.query, withdrawals,
      { tvmazeCredits: req.get('X-Streamio-Avatar-Credits') === 'tvmaze-v1', commonsCredits: req.get('X-Streamio-Avatar-Credits') === 'commons-v1' }));
  });
  app.get('/account/avatar-image/:id', requireAuth, (req, res) => {
    const filename = avatarFile(req.params.id);
    if (!filename) return res.status(404).type('text').send('Picture not found.');
    if (!avatarAvailable(req.params.id, readAvatarAvailability(store.filename))) return unavailableAvatar(res);
    res.set('Cache-Control', 'no-store');
    return res.sendFile(relative(avatarAssetsRoot, filename), { root: avatarAssetsRoot }, error => {
      if (error && !res.headersSent) res.status(error.status || 500).type('text').send('Picture unavailable.');
    });
  });
  app.get('/account/pictures', requireAuth, async (req, res) => {
    pageHeaders(res);
    const account = await store.get(req.auth.username);
    if (!account || account.revision !== req.auth.revision) return res.status(401).type('text').send('Sign in again.');
    res.set('Cache-Control', 'no-store').type('html').send(ownPage(account, req.auth.username, { saved: req.query.saved === '1' }));
  });
  app.post('/account/pictures', requireAuth, originCheck, express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 4 }), async (req, res) => {
    pageHeaders(res);
    const { avatar, revision, previous } = req.body || {};
    try {
      if (!avatarAvailable(avatar, readAvatarAvailability(store.filename)) || typeof revision !== 'string' || typeof previous !== 'string')
        throw Object.assign(Error('Choose a picture.'), { status: 400 });
      await store.update(req.auth.username, current => {
        if (!current || current.revision !== req.auth.revision || revision !== current.revision || (current.avatar || '') !== previous)
          throw Object.assign(Error('Your account changed. Reload before saving.'), { status: 409 });
        if (!avatarAvailable(avatar, readAvatarAvailability(store.filename)))
          throw Object.assign(Error('Choose an available picture.'), { status: 400 });
        return { ...current, avatar };
      });
      return res.redirect(303, '/account/pictures?saved=1');
    } catch (error) {
      const account = await store.get(req.auth.username);
      if (!account) return res.status(401).type('text').send('Sign in again.');
      return res.status(error.status || 503).type('html').send(ownPage(account, req.auth.username,
        { message: error.status ? error.message : 'Could not save. Try again.' }));
    }
  });
}
