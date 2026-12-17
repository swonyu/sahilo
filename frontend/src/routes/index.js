// Copyright (C) 2017-2023 Smart code 203358507

const Addons = require('./Addons');
const Board = require('./Board');
const Discover = require('./Discover');
const StreamingServices = require('./StreamingServices');
const Library = require('./Library');
const Calendar = require('./Calendar').default;
const { default: Details } = require('./Details');
const NotFound = require('./NotFound');
const Search = require('./Search');
const { default: Settings } = require('./Settings');
const Player = require('./Player');
const Intro = require('./Intro');
const React = require('react');
const BooksLoading = require('./Books/Loading');
const Books = React.lazy(() => import('./Books/Books'));
const MangaLoading = require('./Manga/Loading');
const Manga = React.lazy(() => import('./Manga/Manga'));

module.exports = {
    Addons,
    Board,
    Discover,
    StreamingServices,
    Library,
    Calendar,
    Details,
    NotFound,
    Search,
    Settings,
    Player,
    Intro,
    Books,
    BooksLoading,
    Manga,
    MangaLoading,
};
