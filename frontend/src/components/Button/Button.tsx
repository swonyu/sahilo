// Copyright (C) 2017-2023 Smart code 203358507

import { createElement, forwardRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { safeNavigationHref } from '../../router/toPath';
import classNames from 'classnames';
import { LongPressEventType, useLongPress } from 'use-long-press';
import styles from './Button.less';

type Props = {
    className?: string,
    style?: object,
    href?: string,
    target?: string
    download?: string,
    title?: string,
    disabled?: boolean,
    role?: React.AriaRole,
    tabIndex?: number,
    children: React.ReactNode,
    onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>,
    onMouseDown?: React.MouseEventHandler<HTMLDivElement>,
    onMouseUp?: React.MouseEventHandler<HTMLDivElement>,
    onMouseLeave?: React.MouseEventHandler<HTMLDivElement>,
    onLongPress?: () => void,
    onClick?: (event: React.MouseEvent<HTMLDivElement>) => void,
    onDoubleClick?: React.MouseEventHandler<HTMLDivElement>,
};

const Button = forwardRef(({ className, href, disabled, children, onLongPress, onDoubleClick, onKeyDown: onKeyDownProp, onMouseDown: onMouseDownProp, onClick, ...props }: Props, ref) => {
    href = typeof href === 'string' ? safeNavigationHref(href) : href;
    const longPress = useLongPress(disabled ? null : onLongPress!, { detect: LongPressEventType.Pointer });
    const to = typeof href === 'string' && href.startsWith('#/') && typeof props.download !== 'string' ? href.slice(1) : null;
    const component: React.ElementType = to !== null ? Link : typeof href === 'string' && href.length > 0 ? 'a' : 'div';

    const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        const activates = event.key === 'Enter' || event.key === ' ';
        if (disabled || (activates && event.repeat)) {
            if (activates) event.preventDefault();
            return;
        }
        if (typeof onKeyDownProp === 'function') {
            onKeyDownProp(event);
        }

        if (component === 'div' && activates && !event.defaultPrevented) {
            event.preventDefault();
            // @ts-expect-error: Property 'buttonClickPrevented' does not exist on type 'KeyboardEvent'.
            if (!event.nativeEvent.buttonClickPrevented) {
                event.currentTarget.click();
            }
        }
    }, [component, disabled, onKeyDownProp]);

    const onMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (typeof onMouseDownProp === 'function') {
            onMouseDownProp(event);
        }

        // @ts-expect-error: Property 'buttonBlurPrevented' does not exist on type 'MouseEvent'.
        if (!event.nativeEvent.buttonBlurPrevented) {
            event.preventDefault();
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
        }
    }, [onMouseDownProp]);

    return createElement(
        component,
        {
            ...props,
            role: props.role ?? (component === 'div' ? 'button' : undefined),
            tabIndex: disabled ? -1 : props.tabIndex ?? 0,
            ...(disabled ? { 'aria-disabled': true } : {}),
            ref,
            className: classNames(className, styles['button-container'], { 'disabled': disabled }),
            href,
            ...(to !== null ? { to } : {}),
            onKeyDown,
            onMouseDown,
            onClick: disabled ? (event: React.MouseEvent<HTMLDivElement>) => {
                event.preventDefault(); event.stopPropagation();
            } : onClick,
            onDoubleClick: disabled ? undefined : onDoubleClick,
            ...longPress()
        },
        children
    );
});

export default Button;

