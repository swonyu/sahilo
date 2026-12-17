// Copyright (C) 2017-2026 Smart code 203358507

import { useMemo } from 'react';
import CONSTANTS from 'stremio/common/CONSTANTS';
import routesRegexp from 'stremio/common/routesRegexp';

export type MetaLink = {
    label: string,
    href?: string,
};

export type MetaLinkGroup = {
    category: string,
    links: MetaLink[],
};

type MetaLinks = {
    groups: MetaLinkGroup[],
    imdb: MetaLink | null,
    share: MetaLink | null,
};

const ALLOWED_REDIRECTS: RegExp[] = [
    routesRegexp.search.regexp,
    routesRegexp.discover.regexp,
    routesRegexp.metadetails.regexp,
];

const toWarningHref = (url: string) => `https://www.stremio.com/warning#${encodeURIComponent(url)}`;

const parseUrl = (value: string): URL | null => {
    try {
        return new URL(value);
    } catch {
        return null;
    }
};

const NAMED_XML_ENTITIES: Readonly<Record<string, string>> = {
    apos: '\'',
    quot: '"',
    amp: '&',
    lt: '<',
    gt: '>',
};

// One left-to-right pass. Replacements are not scanned again, so `&amp;apos;` stays `&apos;`.
const metaLabel = (name: unknown): string => {
    if (typeof name !== 'string') {
        return '';
    }
    return name.replace(/&(apos|quot|amp|lt|gt);/g, (entity, key: string) => NAMED_XML_ENTITIES[key] ?? entity);
};

const useMetaLinks = (links: Link[] | null | undefined): MetaLinks => {
    return useMemo(() => {
        const groups = new Map<string, MetaLink[]>();
        let imdb: MetaLink | null = null;
        let share: MetaLink | null = null;

        const push = (category: string, link: MetaLink) => {
            const group = groups.get(category) ?? [];
            group.push(link);
            groups.set(category, group);
        };

        (links ?? []).forEach((link) => {
            if (!link || typeof link.category !== 'string' || typeof link.url !== 'string') {
                return;
            }

            const url = parseUrl(link.url);
            if (link.category === CONSTANTS.IMDB_LINK_CATEGORY) {
                const isImdbTitle = url !== null
                    && (url.protocol === 'https:' || url.protocol === 'http:')
                    && (url.hostname === 'imdb.com' || url.hostname === 'www.imdb.com')
                    && url.username === '' && url.password === '' && url.port === ''
                    && /^\/title\/tt\d+\/?$/.test(url.pathname);
                // Providers may synthesize this category from a non-IMDb ID.
                // Keep the supplied score without inventing an IMDb destination.
                if (isImdbTitle || imdb === null) {
                    imdb = { label: metaLabel(link.name), ...(isImdbTitle ? { href: link.url } : {}) };
                }
                return;
            }
            if (url === null) {
                return;
            }

            if (link.category === CONSTANTS.SHARE_LINK_CATEGORY) {
                share = { label: metaLabel(link.name), href: link.url };
            } else if (url.protocol === CONSTANTS.PROTOCOL) {
                if (ALLOWED_REDIRECTS.some((regexp) => regexp.test(url.pathname))) {
                    if (routesRegexp.search.regexp.test(url.pathname)) {
                        const query = url.searchParams.get('search');
                        if (query !== null && metaLabel(query) !== query) {
                            url.searchParams.set('search', metaLabel(query));
                        }
                    }
                    push(link.category, { label: metaLabel(link.name), href: `#${url.pathname}${url.search}` });
                }
            } else if (url.hostname.length > 0) {
                push(link.category, { label: metaLabel(link.name), href: toWarningHref(link.url) });
            }
        });

        return {
            groups: Array.from(groups, ([category, links]) => ({ category, links }))
                .filter(({ category }) => category !== CONSTANTS.WRITERS_LINK_CATEGORY),
            imdb,
            share,
        };
    }, [links]);
};

export default useMetaLinks;
