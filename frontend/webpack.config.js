// Copyright (C) 2017-2023 Smart code 203358507

const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const webpack = require('webpack');
const threadLoader = require('thread-loader');
const HtmlWebPackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const WorkboxPlugin = require('workbox-webpack-plugin');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const TerserPlugin = require('terser-webpack-plugin');
const packageJson = require('./package.json');
const streamioRelease = require('../gateway/release.json');
const UPSTREAM_COMMIT = require('fs').readFileSync(path.join(__dirname, 'SOURCE_COMMIT'), 'utf8').trim();
const pdfRuntimeVersion = require('./scripts/pdfjs-runtime-pin.json').manifestSha256;
const videoRequire = require('module').createRequire(require.resolve('@stremio/stremio-video/package.json'));
const { buildPatterns: libassBuildPatterns } = require('./scripts/check-libass-runtime.cjs');
const hlsWorkerPath = videoRequire.resolve('hls.js/dist/hls.worker.js');
const hlsLicensePath = path.join(path.dirname(videoRequire.resolve('hls.js/package.json')), 'LICENSE');

// Portable source packages have no .git directory; preserve their upstream identity.
const COMMIT_HASH = process.env.STREMIO_SOURCE_COMMIT || (() => {
    try { return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
    catch { return require('fs').readFileSync(path.join(__dirname, 'SOURCE_COMMIT'), 'utf8').trim(); }
})();

const THREAD_LOADER = {
    loader: 'thread-loader',
    options: {
        name: 'shared-pool',
        workers: Math.max(1, Math.min(Number(process.env.STREMIO_BUILD_WORKERS) || 2, os.cpus().length)),
    },
};

threadLoader.warmup(
    THREAD_LOADER.options,
    [
        'babel-loader',
        'ts-loader',
        'css-loader',
        'postcss-loader',
        'less-loader',
    ],
);

module.exports = (env, argv) => ({
    mode: argv.mode,
    parallelism: 8,
    devtool: argv.mode === 'production' ? 'source-map' : 'eval-source-map',
    entry: {
        main: './src/index.js'
    },
    output: {
        path: path.join(__dirname, 'build'),
        publicPath: '/',
        filename: `${COMMIT_HASH}/scripts/[name].[contenthash:12].js`,
        chunkFilename: `${COMMIT_HASH}/scripts/[name].[contenthash:12].js`,
        clean: true,
    },
    module: {
        rules: [
            {
                test: /hls\.worker\.js$/,
                include: hlsWorkerPath,
                type: 'asset/resource',
                generator: {
                    filename: `${COMMIT_HASH}/workers/hls.[contenthash:12].js`
                }
            },
            {
                test: /\.js$/,
                exclude: /node_modules/,
                use: [
                    THREAD_LOADER,
                    {
                        loader: 'babel-loader',
                        options: {
                            presets: [
                                '@babel/preset-env',
                                '@babel/preset-react'
                            ],
                        }
                    }
                ]
            },
            {
                test: /\.(ts|tsx)$/,
                exclude: /node_modules/,
                use: [
                    THREAD_LOADER,
                    {
                        loader: 'ts-loader',
                        options: {
                            happyPackMode: true,
                        }
                    }
                ]
            },
            {
                test: /\.less$/,
                exclude: /node_modules/,
                use: [
                    {
                        loader: MiniCssExtractPlugin.loader,
                        options: {
                            esModule: false
                        }
                    },
                    THREAD_LOADER,
                    {
                        loader: 'css-loader',
                        options: {
                            esModule: false,
                            importLoaders: 2,
                            modules: {
                                namedExport: false,
                                localIdentName: '[local]-[hash:base64:5]'
                            }
                        }
                    },
                    {
                        loader: 'postcss-loader',
                        options: {
                            postcssOptions: {
                                plugins: [
                                    ['cssnano', {
                                        preset: [
                                            'advanced',
                                            {
                                                autoprefixer: {
                                                    add: true,
                                                    remove: true,
                                                    flexbox: false,
                                                    grid: false
                                                },
                                                cssDeclarationSorter: true,
                                                calc: false,
                                                colormin: false,
                                                convertValues: false,
                                                discardComments: {
                                                    removeAll: true,
                                                },
                                                discardOverridden: false,
                                                discardUnused: false,
                                                mergeIdents: false,
                                                normalizeDisplayValues: false,
                                                normalizePositions: false,
                                                normalizeRepeatStyle: false,
                                                normalizeUnicode: false,
                                                normalizeUrl: false,
                                                reduceIdents: false,
                                                reduceInitial: false,
                                                zindex: false
                                            }
                                        ]
                                    }]
                                ]
                            }
                        }
                    },
                    {
                        loader: 'less-loader',
                        options: {
                            lessOptions: {
                                strictMath: true,
                                ieCompat: false
                            }
                        }
                    }
                ]
            },
            {
                test: /\.(ttf|woff2)$/,
                exclude: /node_modules/,
                type: 'asset/resource',
                generator: {
                    filename: 'fonts/[name][ext][query]'
                }
            },
            {
                test: /\.(png|jpe?g|svg)$/,
                exclude: /node_modules/,
                resourceQuery: /inline/,
                type: 'asset/inline'
            },
            {
                test: /\.(png|jpe?g|svg|webp)$/,
                exclude: /node_modules/,
                resourceQuery: { not: [/inline/] },
                type: 'asset/resource',
                generator: {
                    filename: 'images/[name][ext][query]'
                }
            },
            {
                test: /\.wasm$/,
                type: 'asset/resource',
                generator: {
                    filename: `${COMMIT_HASH}/binaries/[name].[contenthash:12][ext][query]`
                }
            }
        ]
    },
    resolve: {
        extensions: ['.tsx', '.ts', '.js', '.json', '.less', '.wasm'],
        alias: {
            'stremio': path.resolve(__dirname, 'src'),
            'stremio-router': path.resolve(__dirname, 'src', 'router'),
            'streamio-hls-worker$': hlsWorkerPath
        }
    },
    devServer: {
        host: '0.0.0.0',
        static: false,
        hot: false,
        server: 'https',
        liveReload: false
    },
    optimization: {
        minimize: true,
        minimizer: [
            new TerserPlugin({
                parallel: Number(process.env.STREMIO_BUILD_WORKERS) === 1 ? false : 2,
                test: /\.js$/,
                // Preserve vendor runtimes byte for byte. Re-minifying HLS's self-contained
                // worker can introduce references to variables outside its worker scope.
                exclude: [/^books-assets\/pdfjs(?:-[a-f0-9]{64})?\//, /^[^/]+\/workers\/hls\.[a-f0-9]{12}\.js$/],
                extractComments: false,
                terserOptions: {
                    ecma: 5,
                    mangle: true,
                    warnings: false,
                    output: {
                        comments: false,
                        beautify: false,
                        wrap_iife: true
                    }
                }
            })
        ]
    },
    plugins: [
        new webpack.NormalModuleReplacementPlugin(/^\.\/hlsConfig$/, (resource) => {
            if (/[\\/]@stremio[\\/]stremio-video[\\/]src[\\/]HTMLVideo$/.test(resource.context)) {
                resource.request = path.join(__dirname, 'src/routes/Player/hlsConfig.js');
            }
        }),
        new webpack.NormalModuleReplacementPlugin(/^\.\/subtitlesRenderer$/, (resource) => {
            if (/[\\/]@stremio[\\/]stremio-video[\\/]src[\\/]withHTMLSubtitles$/.test(resource.context)) {
                resource.request = path.join(__dirname, 'src/routes/Player/subtitleRenderer.js');
            }
        }),
        new webpack.ProgressPlugin(),
        new webpack.EnvironmentPlugin({
            SENTRY_DSN: null,
            ...env,
            SERVICE_WORKER_DISABLED: false,
            DEBUG: argv.mode !== 'production',
            VERSION: packageJson.version,
            STREAMIO_VERSION: streamioRelease.version,
            STREAMIO_CHANNEL: streamioRelease.channel,
            UPSTREAM_COMMIT,
            COMMIT_HASH
        }),
        new webpack.ProvidePlugin({
            Buffer: ['buffer', 'Buffer']
        }),
        argv.mode === 'production' && process.env.SERVICE_WORKER_DISABLED !== 'true' &&
            new WorkboxPlugin.GenerateSW({
                maximumFileSizeToCacheInBytes: 20000000,
                // Keep the PDF engine on demand; do not precache its runtime.
                exclude: [/\.map$/, /^manifest.*\.js$/, /^books-assets\/pdfjs(?:-[a-f0-9]{64})?\//, /^[a-f0-9]{40}\/licenses\/libass\/[^/]+-source\.tar\.gz$/, /^fonts\/NotoSansArabic-Regular-2\.013\.ttf$/],
                clientsClaim: true,
                skipWaiting: false
            }),
        new CopyWebpackPlugin({
            patterns: [
                ...libassBuildPatterns(COMMIT_HASH),
                { from: hlsLicensePath, to: `${COMMIT_HASH}/licenses/hls-Apache-2.0.txt` },
                { from: 'node_modules/@stremio/stremio-video/LICENSE.streamio-upstream', to: 'licenses/stremio-video-MIT.txt' },
                { from: 'node_modules/@stremio/stremio-video/STREAMIO-PATCH-NOTICE.md', to: `${COMMIT_HASH}/licenses/stremio-video-patch.md` },
                { from: 'assets/fonts/NotoSansArabic-2.013-OFL.txt', to: `${COMMIT_HASH}/licenses/NotoSansArabic-2.013-OFL.txt` },
                { from: 'assets/fonts/NotoSansArabic-2.013-provenance.json', to: `${COMMIT_HASH}/licenses/NotoSansArabic-2.013-provenance.json` },
                { from: 'assets/fonts/*-OFL.txt', to: 'licenses/fonts/[name][ext]' },
                { from: 'assets/fonts/TwemojiFlags-LICENSE.md', to: 'licenses/fonts/TwemojiFlags-LICENSE.md' },
                { from: 'assets/fonts/Apache-2.0.txt', to: 'licenses/fonts/Apache-2.0.txt' },
                { from: 'assets/fonts/ATTRIBUTION.md', to: 'licenses/fonts/ATTRIBUTION.md' },
                { from: 'assets/books', to: 'books-assets' },
                { from: 'assets/books/pdfjs', to: `books-assets/pdfjs-${pdfRuntimeVersion}` },
                { from: 'assets/favicons', to: 'favicons' },
                { from: 'assets/branding', to: 'branding' },
                { from: 'assets/images', to: 'images' },
                { from: 'manifest.json', to: 'manifest.json' },
            ]
        }),
        new MiniCssExtractPlugin({
            filename: `${COMMIT_HASH}/styles/[name].[contenthash:12].css`
        }),
        new HtmlWebPackPlugin({
            template: './src/index.html',
            inject: false,
            scriptLoading: 'blocking',
            faviconsPath: 'favicons',
            imagesPath: 'images',
        }),
    ].filter(Boolean)
});
