import { cloneElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';

type Props = {
    children: JSX.Element,
    when: boolean,
    name: string,
    duration?: number,
};

const toMilliseconds = (time: string) => {
    const value = parseFloat(time);
    return Number.isFinite(value) ? value * (time.trim().endsWith('ms') ? 1 : 1000) : 0;
};

const Transition = ({ children, when, name, duration }: Props) => {
    const whenRef = useRef(when);
    whenRef.current = when;
    const [element, setElement] = useState<HTMLElement | null>(null);
    const [mounted, setMounted] = useState(false);

    const [state, setState] = useState('enter');
    const [active, setActive] = useState(false);

    const callbackRef = useCallback((element: HTMLElement | null) => {
        setElement(element);
    }, []);

    const className = useMemo(() => {
        const animationClass = `${name}-${state}`;
        const activeClass = active ? `${name}-active` : null;

        return children && classNames(
            children.props.className,
            animationClass,
            activeClass,
        );
    }, [name, state, active, children]);

    const style = useMemo(() => {
        if (duration !== undefined) return { transitionDuration: `${duration}ms` };
    }, [duration]);

    useEffect(() => {
        setState(when ? 'enter' : 'exit');
        if (when) setMounted(true);
    }, [when]);

    useEffect(() => {
        const animationFrame = requestAnimationFrame(() => {
            setActive(!!element);
        });
        return () => cancelAnimationFrame(animationFrame);
    }, [element]);

    useEffect(() => {
        if (when || state !== 'exit' || !element) return;

        let cancelled = false;
        const finish = () => {
            if (!cancelled && !whenRef.current) setMounted(false);
        };
        const onTransitionEnd = (event: TransitionEvent) => {
            if (event.target === element) finish();
        };
        const computedStyle = getComputedStyle(element);
        const durations = computedStyle.transitionDuration.split(',').map(toMilliseconds);
        const delays = computedStyle.transitionDelay.split(',').map(toMilliseconds);
        const timeout = computedStyle.transitionProperty.split(',').reduce((longest, property, index) => (
            property.trim() === 'none' ? longest : Math.max(longest,
                durations[index % durations.length] + delays[index % delays.length])
        ), 0);
        // An unchanged value or interrupted transition may never emit transitionend.
        const fallback = setTimeout(finish, timeout > 0 ? timeout + 50 : 0);
        element.addEventListener('transitionend', onTransitionEnd);
        return () => {
            cancelled = true;
            clearTimeout(fallback);
            element.removeEventListener('transitionend', onTransitionEnd);
        };
    }, [element, when, state, duration, name]);

    return (
        mounted && cloneElement(children, {
            ref: callbackRef,
            className,
            style,
        })
    );
};

export default Transition;
