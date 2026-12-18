import { useCallback, useEffect, useMemo, useRef } from 'react';

const useTimeout = (duration: number) => {
    const timeout = useRef<NodeJS.Timeout | null>(null);

    const cancel = useCallback(() => {
        if (timeout.current !== null) clearTimeout(timeout.current);
        timeout.current = null;
    }, []);

    const start = useCallback((callback: () => void) => {
        cancel();
        timeout.current = setTimeout(callback, duration);
    }, [cancel, duration]);

    useEffect(() => cancel, [cancel]);

    return useMemo(() => ({ start, cancel }), [start, cancel]);
};

export default useTimeout;
