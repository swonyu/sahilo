import type * as React from 'react';

type LabelProps<T extends HTMLElement> = React.HTMLAttributes<T> & {
    ref: React.RefObject<T>;
    className: string;
    children: React.ReactNode;
};

type Props<T extends HTMLElement> = React.HTMLAttributes<T> & {
    open?: boolean;
    direction?: 'top-left' | 'bottom-left' | 'top-right' | 'bottom-right' | null;
    portal?: boolean;
    autoFocus?: boolean;
    menuClassName?: string;
    renderLabel: (props: LabelProps<T>) => React.ReactNode;
    renderMenu: () => React.ReactNode;
    dataset?: Record<string, unknown> | null;
    onCloseRequest?: (event: {
        type: 'close';
        nativeEvent: KeyboardEvent | MouseEvent | PointerEvent;
        dataset: Record<string, unknown> | null | undefined;
    }) => void;
};

declare const Popup: <T extends HTMLElement = HTMLDivElement>(props: Props<T>) => React.ReactElement;

export = Popup;
