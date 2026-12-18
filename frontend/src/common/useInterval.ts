import { useCallback, useEffect, useMemo, useRef } from 'react';

const useInterval = (duration: number) => {
    const interval = useRef<ReturnType<typeof setInterval> | null>(null);

    const cancel = useCallback(() => {
        if (interval.current !== null) clearInterval(interval.current);
        interval.current = null;
    }, []);

    const start = useCallback((callback: () => void) => {
        cancel();
        interval.current = setInterval(callback, duration);
    }, [cancel, duration]);

    useEffect(() => cancel, [cancel]);

    return useMemo(() => ({ start, cancel }), [start, cancel]);
};

export default useInterval;
