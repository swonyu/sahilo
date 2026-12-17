// Curated official destinations, reviewed2026-11-09. No chapter/image API reuse.
// MANGA Plus terms Article7 explicitly acknowledges links from third-party sites.
export const READING_SOURCES = Object.freeze([{
 id:'mangaplus', name:'MANGA Plus by SHUEISHA', url:'https://mangaplus.shueisha.co.jp/updates',
 mode:'external', description:'Official publisher reading. Opens on MANGA Plus. Available chapters and languages vary by title and region.',
 terms:'https://mangaplus.shueisha.co.jp/terms/eng/'
}]);
const titles=new Map([['mu-55099564912',{site:'MANGA Plus',url:'https://mangaplus.shueisha.co.jp/titles/100020',language:'English',mode:'external'}]]);
export function officialReadingFor(id){const item=titles.get(id);return item?[{...item}]:[];}
