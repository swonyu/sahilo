// Copyright (C) 2017-2025 Smart code 203358507

import React from 'react';
import { flushSync } from 'react-dom';
import { Routes as RRoutes, Route as RRoute, useLocation, useNavigate, useNavigationType, matchPath } from 'react-router';
import type { Location } from 'react-router';
import { useProfile } from 'stremio/common';
import { supportsViewTransitions } from 'stremio/common/Platform/device';
import routerPaths from './routerPaths';
import Route from './Route';
import useWorkspaceAccess from 'stremio/common/useWorkspaceAccess';

type RouterPath = typeof routerPaths[number];
type CachedView = {
    key: string,
    location: Location,
    route: RouterPath,
};

const VIEW_COUNT = Math.max(...routerPaths.map((route) => route.view)) + 1;

const getRouteForLocation = (location: Location) => {
    return routerPaths.find((route) => matchPath({ path: route.path, end: true }, location.pathname));
};

const getNextViews = (currentViews: (CachedView | null)[], location: Location) => {
    const route = getRouteForLocation(location);
    if (!route) {
        return currentViews;
    }

    return Array.from({ length: VIEW_COUNT }, (_, index) => {
        if (index < route.view) {
            return currentViews[index] || null;
        }

        if (index === route.view) {
            return {
                key: `${route.view}:${route.path}`,
                location,
                route,
            };
        }

        return null;
    });
};

const Routes = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const navigationType = useNavigationType();
    const profile = useProfile();
    const workspace = useWorkspaceAccess();
    const previousAuthRef = React.useRef(profile.auth);
    const latestLocationRef = React.useRef(location);
    const [views, setViews] = React.useState<(CachedView | null)[]>(() => getNextViews([], location));

    /**
     * Replaced onRouteChange with following useEffect:
     */
    React.useEffect(() => {
        // Handle redirect if user logs out
        if (previousAuthRef.current !== null && profile.auth === null) {
            previousAuthRef.current = profile.auth;
            navigate(workspace ? '/' : '/intro', { replace: true });
        }

        // Handle redirect if user is logged in on intro screen
        if ((profile.auth !== null || workspace) && location.pathname === '/intro') {
            navigate('/', { replace: true });
        }
        previousAuthRef.current = profile.auth;
    }, [location.pathname, location.search, profile.auth, workspace, navigate]);

    React.useLayoutEffect(() => {
        latestLocationRef.current = location;
        const updateViews = () => setViews((currentViews) => latestLocationRef.current === location
            ? getNextViews(currentViews, location) : currentViews);

        if (
            navigationType === 'PUSH' &&
            supportsViewTransitions &&
            typeof document.startViewTransition === 'function' &&
            !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
            const transition = document.startViewTransition(() => flushSync(updateViews));
            // A newer navigation can skip the animation; its route update still runs.
            void transition.ready.catch(() => undefined);
        } else {
            updateViews();
        }
    }, [location, navigationType]);

    const activeRoute = getRouteForLocation(location);
    const visibleViews = views.filter((view): view is CachedView => view !== null);

    return (
        <div className={'routes-container'}>
            {
                visibleViews.map((view, index) => (
                    <RRoutes key={view.key} location={view.location}>
                        <RRoute
                            path={view.route.path}
                            element={<Route component={view.route.element} focused={index === visibleViews.length - 1 && (
                                view.location.key === location.key
                                || (view.route.retainActivityOnParamChange === true && view.route === activeRoute)
                            )} />}
                        />
                    </RRoutes>
                ))
            }
        </div>
    );
};

export default Routes;
