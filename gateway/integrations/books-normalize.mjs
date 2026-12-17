// Shared catalogue/ranking normalization: remove combining marks after NFKD,
// including Arabic hamza/madda/dagger-alef, without splitting a word in two.
export const normalizeBookSearch = value => String(value ?? '').normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/\u0640/g, '').replace(/\u0671/g, '\u0627')
  .replace(/\u0649/g, '\u064a').toLocaleLowerCase('und');
