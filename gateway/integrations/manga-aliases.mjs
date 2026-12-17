// Small, independently maintained search aids. These are common title transliterations,
// not licensed translations, a provider dataset, or a claim of complete Arabic coverage.
// Match full names only, so a main work's alias is not assigned to a sequel or fan work.
export const normalizeTitle = (value) =>
  (typeof value === 'string' ? value : '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىی]/g, 'ي')
    // Do not merge ta marbuta with ha, or remove hamza from waw/ya.
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

const entries = [
  { searchTitle: 'One Piece', titles: ['One Piece'], aliases: ['ون بيس', 'وان بيس'] },
  { searchTitle: 'Naruto', titles: ['Naruto'], aliases: ['ناروتو'] },
  { searchTitle: 'Bleach', titles: ['Bleach'], aliases: ['بليتش'] },
  { searchTitle: 'Dragon Ball', titles: ['Dragon Ball'], aliases: ['دراغون بول', 'دراجون بول'] },
  { searchTitle: 'Death Note', titles: ['Death Note'], aliases: ['ديث نوت'] },
  { searchTitle: 'Hunter x Hunter', titles: ['Hunter x Hunter', 'Hunter × Hunter'], aliases: ['هانتر إكس هانتر', 'هانتر اكس هانتر'] },
  { searchTitle: 'Shingeki no Kyojin', titles: ['Shingeki no Kyojin', 'Attack on Titan'], aliases: ['شينغيكي نو كيوجين', 'اتاك اون تايتن'] },
  { searchTitle: 'Kimetsu no Yaiba', titles: ['Kimetsu no Yaiba', 'Demon Slayer: Kimetsu no Yaiba'], aliases: ['كيميتسو نو يايبا', 'ديمون سلاير'] },
  { searchTitle: 'Jujutsu Kaisen', titles: ['Jujutsu Kaisen'], aliases: ['جوجوتسو كايسن'] },
  { searchTitle: 'Solo Leveling', titles: ['Solo Leveling', 'Na Honjaman Level Up'], aliases: ['سولو ليفلينج', 'سولو ليفلينغ'] },
];
export const ARABIC_ALIASES = Object.freeze(entries.map(entry => Object.freeze({
  ...entry, titles: Object.freeze(entry.titles), aliases: Object.freeze(entry.aliases),
  origin: 'reviewed-arabic-alias',
})));
const byAlias = new Map();
for (const entry of ARABIC_ALIASES) for (const alias of entry.aliases) byAlias.set(normalizeTitle(alias), entry);
export const resolveArabicAlias = query => byAlias.get(normalizeTitle(query)) || null;
export function aliasesForTitles(names) {
  const normalized = new Set(names.filter(name => typeof name === 'string').map(normalizeTitle));
  return ARABIC_ALIASES.find(entry => entry.titles.some(title => normalized.has(normalizeTitle(title)))) || null;
}
