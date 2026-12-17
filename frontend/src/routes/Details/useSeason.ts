// Copyright (C) 2017-2026 Smart code 203358507

import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { SeasonSelection } from 'stremio/common/useSeasons';

const useSeason = (): [SeasonSelection | null, (season: SeasonSelection) => void] => {
    const location = useLocation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();

    const season = useMemo(() => {
        const value = searchParams.get('season');
        if (value === 'other') return value;
        return value !== null && value !== '' && !Number.isNaN(Number(value)) ?
            parseInt(value, 10)
            :
            null;
    }, [searchParams]);

    const setSeason = useCallback((season: SeasonSelection) => {
        const nextSearchParams = new URLSearchParams(searchParams);
        nextSearchParams.set('season', String(season));
        const pathname = location.pathname.replace(/\/$/, '');
        navigate(`${pathname}?${nextSearchParams}`, { replace: true, state: location.state });
    }, [location.pathname, location.state, searchParams, navigate]);

    return [season, setSeason];
};

export default useSeason;
