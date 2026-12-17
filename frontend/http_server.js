#!/usr/bin/env node

// Copyright (C) 2017-2023 Smart code 203358507

const INDEX_CACHE = 7200;
const ASSETS_CACHE = 2629744;
const HTTP_PORT = 8081;

const express = require(require.resolve('express', { paths: [require('node:path').resolve(__dirname, '../gateway')] }));
const path = require('path');
const fs = require('node:fs');

const build_path = path.resolve(__dirname, 'build');

function createWebApp(directory = build_path) {
    return express().use((req, res, next) => {
        if (!['GET', 'HEAD'].includes(req.method) || req.headers.range) return next();
        // Serve build-time compression; don't recompress large bundles per viewer.
        const pathname = req.path;
        if (!/\.(js|css|wasm)$/.test(pathname)) return next();
        const filename = path.resolve(directory, '.' + pathname);
        if (!filename.startsWith(path.resolve(directory) + path.sep)) return next();
        const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
        const suffix = encoding === 'br' ? '.br' : encoding === 'gzip' ? '.gz' : null;
        res.vary('Accept-Encoding');
        if (!suffix || !fs.existsSync(filename + suffix)) return next();
        res.type(path.extname(pathname));
        res.set('Content-Encoding', encoding);
        const queryIndex = req.url.indexOf('?');
        req.url = (queryIndex < 0 ? req.url : req.url.slice(0, queryIndex)) + suffix +
            (queryIndex < 0 ? '' : req.url.slice(queryIndex));
        next();
    }).use(express.static(directory, {
        setHeaders: (res, filename) => {
            if (filename === path.join(directory, 'index.html')) res.set('cache-control', `public, max-age: ${INDEX_CACHE}`);
            else res.set('cache-control', `public, max-age: ${ASSETS_CACHE}`);
        }
    })).use((_req, res) => {
        res.status(404).send('<h1>404! Page not found</h1>');
    });
}

if (require.main === module) createWebApp().listen(HTTP_PORT, '127.0.0.1', () => console.info(`Static preview on http://127.0.0.1:${HTTP_PORT}`));
module.exports = { createWebApp };
