const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const babel = require('@babel/core');
const source = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/Books/Loading'), 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
for (const language of ['en', 'ar-SA']) test(`Books lazy loading keeps the navigation shell and ${language} status`, () => {
    const module = { exports: {} };
    vm.runInNewContext(source, { module, require(name) {
        if (name === 'react') return React;
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language } }) };
        if (name === 'stremio/components') return { MainNavBars: ({ route, children }) => React.createElement('main', { 'data-shell-route': route }, children) };
        if (name === './Books.less') return {};
        return require('../src/routes/Books/' + name.slice(2));
    } });
    const markup = renderToStaticMarkup(React.createElement(module.exports));
    assert.match(markup, /data-shell-route="books"/);
    assert.match(markup, /role="status" aria-live="polite"/);
    assert.match(markup, language.startsWith('ar') ? /dir="rtl".*جارٍ تحميل/ : /dir="ltr".*Loading the book collection/);
});
test('Books router uses its statically exported shell while the page module loads', () => {
    const route = fs.readFileSync(require.resolve('../src/router/routerPaths.tsx'), 'utf8');
    assert.match(route, /path: '\/books',[\s\S]*?fallback=\{<routes\.BooksLoading \/>\}><routes\.Books/);
    const exports = fs.readFileSync(require.resolve('../src/routes/index.js'), 'utf8');
    assert.match(exports, /const BooksLoading = require\('\.\/Books\/Loading'\)/);
    assert.match(exports, /\n\s+BooksLoading,/);
});
