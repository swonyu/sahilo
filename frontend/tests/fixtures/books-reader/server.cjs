// Loopback-only manual fixture. Uses the actual Books component, React, styles and pinned PDF.js.
// No gateway, account, public network, service worker, dependency install or commercial PDF.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const less = require('less');
const root = path.resolve(__dirname, '../../..');
const routes = path.join(root, 'src/routes/Books');
function originalPdf() {
    const objects = [null,
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
        ...[6, 7, 8].map(id => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 9 0 R >> >> /Contents ${id} 0 R >>`),
        ...[1, 2, 3].map(n => {
            const content = `BT /F1 26 Tf 50 700 Td (Original Books QA - Page ${n}) Tj 0 -45 Td /F1 14 Tf (Created for this local test. No third-party content.) Tj ET`;
            return `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
        }), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    let output = '%PDF-1.4\n', offsets = [0];
    for (let i = 1; i < objects.length; i++) { offsets.push(Buffer.byteLength(output)); output += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
    const xref = Buffer.byteLength(output);
    output += `xref\n0 ${objects.length}\n0000000000 65535 f \n` + offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
    output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(output);
}
const pdf = originalPdf();
function javascript() {
    const modules = {};
    for (const name of ['PdfReader', 'booksCopy', 'booksPolicy', 'booksProgress']) {
        const source = fs.readFileSync(path.join(routes, name + '.js'), 'utf8');
        modules['./' + name] = name === 'PdfReader' ? babel.transformSync(source, { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code : source;
    }
    modules['../../common/workspaceAccessRequest'] = fs.readFileSync(path.join(root, 'src/common/workspaceAccessRequest.js'), 'utf8');
    return `const factories = {${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ': function(module, exports, require) {\n' + source + '\n}').join(',')}};
const cache = {}; const type = { isRequired: {} };
function require(name) { if(name === 'react') return React; if(name === 'prop-types') return { object: type, string: type, func: type }; if(name === './Books.less') return new Proxy({}, { get: (_, key) => key }); if(cache[name]) return cache[name].exports; const module = { exports: {} }; cache[name] = module; factories[name](module, module.exports, require); return module.exports; }
const PdfReader = require('./PdfReader');
const { primeWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const { STORAGE_KEY } = require('./booksProgress');
const A = 'a'.repeat(64), B = 'b'.repeat(64);
const catalogBook = { id: 'original-fixture', providerId: 'fixture', title: 'Original Books QA', sourceUrl: '/fixture.pdf', bytes: ${pdf.length}, license: { label: 'Original QA content', url: '/fixture.pdf' } };
function App() {
 const [owner, setOwner] = React.useState(A), [language, setLanguage] = React.useState('en'), [book, setBook] = React.useState(null), [audit, setAudit] = React.useState('');
 const expired = React.useCallback(() => setBook(null), []);
 const prime = value => { primeWorkspaceAccess({ username: 'fixture', accountId: value }); localStorage.setItem('streamio-account', value); };
 React.useEffect(() => { prime(owner); }, [owner]);
 const switchOwner = () => { const value = owner === A ? B : A; prime(value); setBook(null); setOwner(value); };
 return React.createElement('main', { className: 'books', dir: language === 'ar' ? 'rtl' : 'ltr' },
  React.createElement('h1', null, 'Local Books reader fixture'),
  React.createElement('p', null, 'Original PDF, test-only accounts, loopback only. No sync or uploads.'),
  React.createElement('button', { onClick: () => setLanguage(language === 'en' ? 'ar' : 'en') }, 'Switch language'),
  React.createElement('button', { onClick: switchOwner }, 'Switch fixture account'),
  React.createElement('p', null, 'Fixture account ' + (owner === A ? 'A' : 'B')),
  book ? React.createElement(PdfReader, { key: owner, book, identity: owner, language, onClose: () => setBook(null), onSessionExpired: expired, onDownload: event => event.preventDefault() }) : React.createElement('div', null,
   React.createElement('button', { onClick: () => { prime(owner); setBook(catalogBook); } }, 'Open curated fixture'),
   React.createElement('label', null, 'Select original local PDF', React.createElement('input', { type: 'file', accept: '.pdf', onChange: event => { const file = event.target.files[0]; event.target.value = ''; if(file) { prime(owner); setBook({ id: 'local', title: file.name, file }); } } }))),
  React.createElement('details', null, React.createElement('summary', null, 'Storage audit'), React.createElement('button', { onClick: () => setAudit(localStorage.getItem(STORAGE_KEY) || 'No progress') }, 'Refresh storage audit'), React.createElement('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, audit)));
}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));`;
}
const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
    res.setHeader('Cache-Control', 'no-store');
    try {
        if (pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Books resume fixture</title><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script src="/fixture.js"></script></body></html>'); }
        else if (pathname === '/fixture.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(javascript()); }
        else if (pathname === '/fixture.css') { res.setHeader('Content-Type', 'text/css'); res.end('body { margin:0; background:#17151d; font:16px system-ui } ' + (await less.render(fs.readFileSync(path.join(routes, 'Books.less'), 'utf8'))).css); }
        else if (pathname === '/react.js' || pathname === '/react-dom.js') {
            const name = pathname === '/react.js' ? 'react' : 'react-dom'; res.setHeader('Content-Type', 'text/javascript');
            res.end(fs.readFileSync(path.join(path.dirname(require.resolve(name + '/package.json')), 'umd', name + '.development.js')));
        } else if (pathname === '/fixture.pdf' || pathname === '/books/api/pdf/original-fixture') { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Length', pdf.length); res.end(pdf); }
        else if (pathname.startsWith('/books-assets/pdfjs/')) {
            const base = path.join(root, 'assets/books/pdfjs'), file = path.resolve(base, '.' + pathname.slice('/books-assets/pdfjs'.length));
            if (!file.startsWith(base + path.sep) || !fs.statSync(file).isFile()) throw Error('not_found');
            res.setHeader('Content-Type', file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'); fs.createReadStream(file).pipe(res);
        } else { res.writeHead(404); res.end(); }
    } catch { if (!res.headersSent) res.writeHead(500); res.end('Fixture failed'); }
});
if (process.argv.includes('--write-pdf')) { fs.writeFileSync(process.argv[process.argv.indexOf('--write-pdf') + 1], pdf); }
else server.listen(Number(process.env.PORT) || 3187, '127.0.0.1', () => console.log('Books fixture: http://127.0.0.1:' + server.address().port));
