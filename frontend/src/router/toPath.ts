// Copyright (C) 2017-2026 Smart code 203358507
// Streamio internal navigation guard, 2026. GPL-2.0; see frontend/LICENSE.md.
// Threat references: https://github.com/advisories/GHSA-9jcx-v3wj-wh4m
// https://github.com/advisories/GHSA-wrjc-x8rr-h8h6

const unsafeWhitespace = (value: string): boolean =>
    (value.length > 0 && value.charCodeAt(0) <= 32) ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);

// Provider deep links are route paths, never external navigation destinations.
const toPath = (link: string): string => {
    const path = link.startsWith('#') ? link.slice(1) : link;
    return unsafeWhitespace(path) || /^[a-z][a-z0-9+.-]*:|^[\\/]{2}|^\\|^#/i.test(path) ? '/' : path;
};

// Keep explicit external links working, but never let malformed route hrefs
// become browser-level external navigations on modified clicks.
export const safeNavigationHref = (href: string): string => {
    if (href.startsWith('#')) return `#${toPath(href)}`;
    return unsafeWhitespace(href) || /^[\\/]{2}|^\\/.test(href) ? '#/' : href;
};

export default toPath;
