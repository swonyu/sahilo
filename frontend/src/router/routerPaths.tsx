// Copyright (C) 2017-2025 Smart code 203358507

import React from 'react';
import routes from 'stremio/routes';
import { PLAYER_PATH, META_DETAILS_PATH, LEGACY_META_DETAILS_PATH } from './getBackFallback';

export default [
    {
        path: '/intro',
        view: 1,
        element: <routes.Intro />,
    },
    {
        path: '/discover/:transportUrl?/:type?/:catalogId?',
        // Keep the filter sheet active while this same catalogue route updates.
        retainActivityOnParamChange: true,
        view: 1,
        element: <routes.Discover />,
    },
    {
        path: '/services',
        view: 1,
        element: <routes.StreamingServices />,
    },
    {
        path: '/library/:type?',
        view: 1,
        element: <routes.Library />,
    },
    {
        path: '/calendar/:year?/:month?',
        view: 1,
        element: <routes.Calendar />,
    },
    {
        path: '/continuewatching/:type?',
        view: 1,
        element: <routes.Library />,
    },
    {
        path: '/search',
        view: 1,
        element: <routes.Search />,
    },
    {
        path: META_DETAILS_PATH,
        view: 2,
        element: <routes.Details />,
    },
    {
        path: LEGACY_META_DETAILS_PATH,
        view: 2,
        element: <routes.Details />,
    },
    {
        path: '/addons/:type?/:transportUrl?/:catalogId?',
        view: 3,
        element: <routes.Addons />,
    },
    {
        path: '/settings/:page?',
        view: 3,
        element: <routes.Settings />,
    },
    {
        path: '/books',
        view: 1,
        element: <React.Suspense fallback={<routes.BooksLoading />}><routes.Books /></React.Suspense>,
    },
    {
        path: '/manga',
        view: 1,
        element: <React.Suspense fallback={<routes.MangaLoading />}><routes.Manga /></React.Suspense>,
    },
    {
        path: PLAYER_PATH,
        view: 4,
        element: <routes.Player />,
    },
    {
        path: '/',
        view: 0,
        element: <routes.Board />,
    },
    {
        path: '*',
        view: 1,
        element: <routes.NotFound />,
    },
];
