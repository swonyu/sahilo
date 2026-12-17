// Unchanged publisher PDF metadata, reviewed in openintro-source-research.json.
// The fixed local loader has no publisher hotlink/proxy or other network path.
export const OPENINTRO_BOOK = Object.freeze({
  id: 'openintro-os4-screenreader', providerId: 'openintro', provider: 'OpenIntro',
  title: 'OpenIntro Statistics', authors: 'David Diez; Mine Çetinkaya-Rundel; Christopher D Barr',
  language: 'English', languageCode: 'en', format: 'PDF', accessType: 'verified_pdf',
  availability: 'verified_pdf', availabilityScore: 1, publisher: 'OpenIntro', year: 2019,
  editionVersion: 'fourth-edition-screenreader-2022-10-21',
  description: 'Fourth Edition, original screen-reader PDF, updated October 21, 2022. All 465 pages are included. This version has different page numbers from the standard PDF; use section numbers when comparing editions.',
  sourceUrl: 'https://www.openintro.org/book/os/',
  // Provenance and cache identity only. Never passed to a remote PDF transport.
  pdfUrl: 'https://www.openintro.org/go/?id=os4_for_screen_reader_orig',
  pdfBytes: 20947445, bytes: 20947445, pageCount: 465,
  pdfSha256: 'e261e4aea0eb4f0fd2b9d340604918ee7145e1a98e00313575c88977b671cb40',
  license: Object.freeze({ label: 'CC BY-SA 3.0 Unported', url: 'https://creativecommons.org/licenses/by-sa/3.0/' }),
  rightsNote: 'OpenIntro Statistics, Fourth Edition (original screen-reader PDF), by David Diez, Mine Çetinkaya-Rundel and Christopher D Barr. Copyright 2019; updated October 21, 2022. Published by OpenIntro. The PDF is unchanged and shared under CC BY-SA 3.0 Unported, except separately credited photographs, whose notices are preserved. OpenIntro does not endorse Sahilo.',
});

export const openIntroBook = id => id === OPENINTRO_BOOK.id ? OPENINTRO_BOOK : undefined;
export const isOpenIntroPdf = book => book?.providerId === OPENINTRO_BOOK.providerId &&
  book.id === OPENINTRO_BOOK.id && book.pdfUrl === OPENINTRO_BOOK.pdfUrl &&
  book.pdfBytes === OPENINTRO_BOOK.pdfBytes && book.pdfSha256 === OPENINTRO_BOOK.pdfSha256;
