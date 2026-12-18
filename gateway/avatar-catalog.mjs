import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const assets = new URL('./account-assets/', import.meta.url);
const categories = Object.freeze({ originals: 'Originals', anime: 'Anime', games: 'Games', tv: 'TV Shows', characters: 'Characters', celebrities: 'Celebrities' });
const safeId = /^(?:(?:classic|anime)-(?:[0-9]|1[0-5])|(?:pokemon|character|anilist)-[1-9][0-9]{0,7})$/;
const safeImage = /^\/account-assets\/portraits\/[a-z0-9][a-z0-9_-]*\.(?:png|jpg|jpeg|webp)$/;
const normalize = value => String(value || '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const commonsLicenses = new Map([['CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/'],
  ...['2.0', '2.5', '3.0', '4.0'].flatMap(version => ['BY', 'BY-SA'].map(kind =>
    [`CC ${kind} ${version}`, `https://creativecommons.org/licenses/${kind.toLowerCase()}/${version}/`]))]);
const plainCredit = (value, maximum) => typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[^\x20-\x7e\x80-\uffff]|[<>]/.test(value);
const commonsFileUrl = value => {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'commons.wikimedia.org' && !url.port && !url.username && !url.password &&
      !url.search && !url.hash && /^\/wiki\/File:.+/.test(url.pathname) && plainCredit(decodeURIComponent(url.pathname.slice(11)), 1800);
  } catch { return false; }
};

export function validateAvatarCatalog(input) {
  if (!Array.isArray(input) || input.length > 10000) throw Error('Invalid avatar catalog');
  const ids = new Set();
  return Object.freeze(input.map(item => {
    if (!item || !safeId.test(item.id) || ids.has(item.id) || !Object.hasOwn(categories, item.category) ||
        typeof item.name !== 'string' || !item.name.trim() || item.name.length > 120 ||
        typeof item.collection !== 'string' || !item.collection.trim() || item.collection.length > 120)
      throw Error('Invalid avatar catalog entry');
    ids.add(item.id);
    if (item.sprite) {
      if (!['classic', 'anime'].includes(item.sprite.set) || !Number.isInteger(item.sprite.index) ||
          item.sprite.index < 0 || item.sprite.index > 15 || item.id !== `${item.sprite.set}-${item.sprite.index}` || item.image)
        throw Error('Invalid avatar sprite');
    } else if (typeof item.image !== 'string' || !safeImage.test(item.image)) throw Error('Invalid avatar image');
    let credit;
    if (item.credit !== undefined) {
      const c = item.credit;
      if (c?.provider === 'Wikimedia Commons') {
        if (!commonsFileUrl(c.sourceUrl) || !plainCredit(c.creator, 300) || !plainCredit(c.attribution, 1200) ||
            !plainCredit(c.modifications, 300) || !commonsLicenses.has(c.license) || commonsLicenses.get(c.license) !== c.licenseUrl || item.sprite)
          throw Error('Invalid avatar credit');
        credit = Object.freeze({ provider: c.provider, sourceUrl: c.sourceUrl, creator: c.creator, attribution: c.attribution,
          license: c.license, licenseUrl: c.licenseUrl, modifications: c.modifications });
      } else {
        if (!c || c.provider !== 'TVmaze' || typeof c.sourceUrl !== 'string' ||
          !/^https:\/\/www\.tvmaze\.com\/(?:shows|characters)\/[1-9][0-9]*\/[a-z0-9-]+$/.test(c.sourceUrl) ||
          c.metadataLicense !== 'CC BY-SA 4.0' || c.metadataLicenseUrl !== 'https://creativecommons.org/licenses/by-sa/4.0/')
          throw Error('Invalid avatar credit');
        credit = Object.freeze({ provider: c.provider, sourceUrl: c.sourceUrl,
          metadataLicense: c.metadataLicense, metadataLicenseUrl: c.metadataLicenseUrl });
      }
    }
    if (item.category === 'celebrities' && credit?.provider !== 'Wikimedia Commons') throw Error('Invalid avatar credit');
    return Object.freeze({ id: item.id, name: item.name, category: item.category, collection: item.collection,
      ...(item.sprite ? { sprite: Object.freeze({ ...item.sprite }) } : { image: item.image }), ...(credit ? { credit } : {}) });
  }));
}

export const avatarCatalog = validateAvatarCatalog(JSON.parse(readFileSync(new URL('avatar-catalog.json', assets), 'utf8')));
const byId = new Map(avatarCatalog.map(item => [item.id, item]));
const searchText = new Map(avatarCatalog.map(item => [item.id, normalize(`${item.name} ${item.collection}`)]));
const featuredAnime = [];
const featuredCollections = new Set();
for (const item of avatarCatalog) {
  if (item.category === 'anime' && !item.sprite && !featuredCollections.has(item.collection)) {
    featuredAnime.push(item);
    featuredCollections.add(item.collection);
    if (featuredAnime.length === 12) break;
  }
}
const featuredGames = [25, 6, 133, 150, 151, 448, 658, 1, 7, 39, 94, 143].map(id => byId.get(`pokemon-${id}`)).filter(Boolean);
const featuredOriginals = avatarCatalog.filter(item => item.category === 'originals').slice(0, 12);
const featured = [];
for (let index = 0; index < 12; index++)
  for (const group of [featuredAnime, featuredGames, featuredOriginals]) if (group[index]) featured.push(group[index]);
const featuredIds = new Set(featured.map(item => item.id));
const browseOrder = [...featured, ...avatarCatalog.filter(item => !featuredIds.has(item.id))];
export const getAvatar = value => typeof value === 'string' ? byId.get(value) || null : null;
export const validCatalogAvatar = value => Boolean(getAvatar(value));
export const avatarFile = value => {
  const item = getAvatar(value);
  return item?.image ? fileURLToPath(new URL(item.image.slice('/account-assets/'.length), assets)) : null;
};
const byFilename = new Map(avatarCatalog.filter(item => item.image).map(item => [item.image.split('/').at(-1), item]));
export const avatarFromFilename = filename => byFilename.get(filename) || null;
export const publicAvatar = item => item && ({ ...item,
  ...(item.image ? { image: '/account/avatar-image/' + encodeURIComponent(item.id) } : {}) });

export function searchAvatars(query = {}, withdrawals = new Set(), { tvmazeCredits = false, commonsCredits = false } = {}) {
  const q = normalize(typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '');
  const visibleCategories = Object.entries(categories).filter(([id]) => id === 'celebrities' ? commonsCredits === true :
    tvmazeCredits === true || commonsCredits === true || !['tv', 'characters'].includes(id));
  const category = visibleCategories.some(([id]) => id === query.category) ? query.category : 'all';
  const collection = typeof query.collection === 'string' ? query.collection.slice(0, 120) : '';
  const ordered = category === 'all' && !q && !collection ? browseOrder : avatarCatalog;
  const available = item => withdrawals !== null && !withdrawals.has(item.id) && (!item.credit ||
    (item.credit.provider === 'TVmaze' && (tvmazeCredits === true || commonsCredits === true)) ||
    (item.credit.provider === 'Wikimedia Commons' && commonsCredits === true));
  const inCategory = ordered.filter(item => available(item) && (category === 'all' || item.category === category));
  const collectionCounts = new Map();
  inCategory.forEach(item => collectionCounts.set(item.collection, (collectionCounts.get(item.collection) || 0) + 1));
  const matching = inCategory.filter(item => (!collection || item.collection === collection) &&
    (!q || searchText.get(item.id).includes(q)));
  const pageSize = 36;
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const requested = typeof query.page === 'string' && /^\d{1,6}$/.test(query.page) ? Number(query.page) : 1;
  const page = Math.max(1, Math.min(pages, requested));
  return { items: matching.slice((page - 1) * pageSize, page * pageSize).map(publicAvatar),
    total: matching.length, page, pageSize, pages,
    categories: visibleCategories.map(([id, label]) => ({ id, label, count: avatarCatalog.filter(item => available(item) && item.category === id).length })),
    collections: [...collectionCounts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)) };
}
