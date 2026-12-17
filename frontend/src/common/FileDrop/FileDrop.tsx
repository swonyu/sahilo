import React, { ChangeEvent, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { isFileType, isFileTypeSupported } from './utils';
import styles from './styles.less';

export type FileType = string;
export type FileDropListener = (file: File, buffer: ArrayBuffer, supported: boolean) => void;
export type FileDropOptions = {
    maxBytes?: number,
    onError?: (reason: 'too-large' | 'read-failed') => void,
    captureReadGuard?: () => (() => boolean),
};

type Subscription = { type: FileType, listener: FileDropListener, options?: FileDropOptions };

// Torrent imports already have a 16 MiB limit. Subtitle consumers can opt into
// a smaller limit without changing other file types or wildcard observers.
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const HEADER_BYTES = 64;

export const createFileDropReader = (getSubscriptions: () => Subscription[]) => {
    let request = 0;
    const cancel = () => { request += 1; };
    const read = async (file: File, onlyListener?: FileDropListener) => {
        const currentRequest = ++request;
        const sniffType = !file.type || ['text/plain', 'application/octet-stream'].includes(file.type);
        // Native pickers may label SRT files text/srt. Validate this alias before delivery.
        const srtAlias = file.type === 'text/srt';
        // A file selected from one feature must not dispatch into other file consumers.
        const captured = getSubscriptions().filter((subscription) => !onlyListener || subscription.listener === onlyListener).map((subscription) => ({
            subscription,
            valid: subscription.options?.captureReadGuard?.() ?? (() => true),
        }));
        const current = (entry: typeof captured[number]) => currentRequest === request
            && getSubscriptions().includes(entry.subscription) && entry.valid();
        if (!captured.length) return;
        let targets = captured.filter(({ subscription }) => subscription.type !== '*'
            && (sniffType || subscription.type === (srtAlias ? 'application/x-subrip' : file.type)));
        const report = (reason: 'too-large' | 'read-failed', entries = targets) => {
            const callbacks = new Set(entries.filter(current).map(({ subscription }) => subscription.options?.onError).filter(Boolean));
            callbacks.forEach((callback) => callback?.(reason));
        };
        const limit = (entry: typeof captured[number]) => entry.subscription.options?.maxBytes ?? DEFAULT_MAX_BYTES;
        try {
            // Unknown MIME types need only a bounded header to choose a consumer.
            // Never allocate a whole file merely to discover it is a subtitle.
            let header: ArrayBuffer | undefined;
            if (sniffType || srtAlias || !targets.length) {
                header = await file.slice(0, HEADER_BYTES).arrayBuffer();
                if (sniffType || srtAlias) targets = targets.filter(({ subscription }) => isFileType(header!, subscription.type, srtAlias));
            }
            const matched = targets;
            targets = targets.filter(current);
            if (currentRequest !== request) return;
            if (matched.length && !targets.length) return;
            if (!targets.length) {
                if (onlyListener) return captured.some(current) ? false : undefined;
                // Wildcard observers only need a header to explain unsupported
                // files. They must not bypass a typed consumer's memory limit.
                captured.filter((entry) => entry.subscription.type === '*' && current(entry))
                    .forEach(({ subscription }) => subscription.listener(file, header!, isFileTypeSupported(header!)));
                return;
            }
            const rejected = targets.filter((entry) => !Number.isFinite(file.size) || file.size > limit(entry));
            report('too-large', rejected);
            targets = targets.filter((entry) => !rejected.includes(entry));
            if (rejected.length && !targets.length) return;
            const maximum = Math.max(...targets.map(limit));
            if (!Number.isFinite(file.size) || file.size > maximum || file.size < 0) return;
            const buffer = await file.arrayBuffer();
            const oversized = targets.filter((entry) => buffer.byteLength > limit(entry));
            report('too-large', oversized);
            targets = targets.filter((entry) => !oversized.includes(entry));
            if (buffer.byteLength > maximum) return;
            captured.filter((entry) => entry.subscription.type === '*' && current(entry))
                .forEach(({ subscription }) => subscription.listener(file, buffer, isFileTypeSupported(buffer)));
            targets.filter(current).forEach(({ subscription }) => subscription.listener(file, buffer, true));
        } catch {
            report('read-failed', onlyListener && !targets.length ? captured : targets);
        }
    };
    return { read, cancel };
};

type FileDropContext = {
    on: (type: FileType, listener: FileDropListener, options?: FileDropOptions) => void,
    off: (type: FileType, listener: FileDropListener) => void,
    read: (file: File, onlyListener: FileDropListener) => Promise<boolean | void>,
};

const FileDropContext = createContext({} as FileDropContext);

type Props = {
    children: React.ReactNode,
};

const FileDropProvider = ({ children }: Props) => {
    const listeners = useRef<Subscription[]>([]);
    const [active, setActive] = useState(false);

    const on = useCallback((type: FileType, listener: FileDropListener, options?: FileDropOptions) => {
        listeners.current = [...listeners.current, { type, listener, options }];
    }, []);

    const off = useCallback((type: FileType, listener: FileDropListener) => {
        listeners.current = listeners.current.filter((entry) => entry.type !== type || entry.listener !== listener);
    }, []);

    const reader = useMemo(() => createFileDropReader(() => listeners.current), []);
    const readFile = reader.read;
    const value = useMemo(() => ({ on, off, read: readFile }), [on, off, readFile]);
    useEffect(() => () => {
        reader.cancel();
        listeners.current = [];
    }, [reader]);

    const onChange = (event: ChangeEvent) => {
        event.preventDefault();

        const input = event.target as HTMLInputElement;

        if (input.files && input.files.length > 0) {
            readFile(input.files[0]);
        }

        setActive(false);
        input.files = new DataTransfer().files;
    };

    useEffect(() => {
        let dragDepth = 0;

        const onDragStart = (event: DragEvent) => {
            event.preventDefault();
        };

        const onDragEnter = (event: DragEvent) => {
            if (!event.dataTransfer?.types.includes('Files')) return;

            event.preventDefault();
            dragDepth += 1;
            setActive(true);
        };

        const onDragOver = (event: DragEvent) => {
            if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
        };

        const onDragLeave = () => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) setActive(false);
        };

        const onDrop = (event: DragEvent) => {
            if (!event.dataTransfer?.types.includes('Files')) return;

            event.preventDefault();
            dragDepth = 0;
            setActive(false);

            const file = event.dataTransfer.files[0];
            if (file) readFile(file);
        };

        window.addEventListener('dragstart', onDragStart);
        window.addEventListener('dragenter', onDragEnter);
        window.addEventListener('dragover', onDragOver);
        window.addEventListener('dragleave', onDragLeave);
        window.addEventListener('drop', onDrop);

        return () => {
            window.removeEventListener('dragstart', onDragStart);
            window.removeEventListener('dragenter', onDragEnter);
            window.removeEventListener('dragover', onDragOver);
            window.removeEventListener('dragleave', onDragLeave);
            window.removeEventListener('drop', onDrop);
        };
    }, [readFile]);

    return (
        <FileDropContext.Provider value={value}>
            { children }
            <div aria-hidden={!active} className={classNames(styles['file-drop-container'], { 'active': active })}>
                <input type={'file'} aria-label={'Choose a file to open'} tabIndex={-1} className={styles['file-input']} onChange={onChange} />
            </div>
        </FileDropContext.Provider>
    );
};

const useFileDrop = () => {
    return useContext(FileDropContext);
};

export {
    FileDropProvider,
    useFileDrop,
};
