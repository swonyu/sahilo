const path = require('node:path');
const base = require('../arabic-integration/webpack.config.cjs');
const Html = require('html-webpack-plugin');
module.exports = { ...base, entry: path.join(__dirname,'entry.jsx'),
    module: { rules: base.module.rules.map(rule => rule.test.test('test.less') ? { ...rule,
        use: [{loader:rule.use[0],options:{esModule:false}},...rule.use.slice(1)] } : rule) },
    resolve: { ...base.resolve, alias: { ...base.resolve.alias,
        'stremio/services$':path.join(__dirname,'fixtures.js'), 'stremio/core$':path.join(__dirname,'fixtures.js'), 'stremio/common$':path.join(__dirname,'fixtures.js') } },
    plugins: [...base.plugins.filter(p => p.constructor.name !== 'HtmlWebpackPlugin'), new Html({template:path.join(__dirname,'index.html')})] };
