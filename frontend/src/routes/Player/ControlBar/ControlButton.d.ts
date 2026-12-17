// Sahlio local type declaration, 2026-11-17. GPL-2.0; see frontend/LICENSE.md.
// Declares the existing locally added CommonJS ControlButton; no runtime change.
import type * as React from 'react';

type ControlButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
    label: string;
    children: React.ReactNode;
};

declare const ControlButton: React.ForwardRefExoticComponent<
    React.PropsWithoutRef<ControlButtonProps> & React.RefAttributes<HTMLButtonElement>
>;

export = ControlButton;
