import { useEffect } from 'react';
import { type FileType, type FileDropListener, type FileDropOptions, useFileDrop } from './FileDrop';

const useFileDropListener = (types: readonly FileType[], listener: FileDropListener, options?: FileDropOptions) => {
    const { on, off } = useFileDrop();

    useEffect(() => {
        types.forEach((type) => on(type, listener, options));
        return () => types.forEach((type) => off(type, listener));
    }, [types, listener, options, on, off]);
};

export default useFileDropListener;
