// Copyright (C) 2017-2023 Smart code 203358507

import React, { useCallback, useState } from 'react';

type Props = React.ImgHTMLAttributes<HTMLImageElement> & {
    className?: string,
    src?: string,
    alt?: string,
    fallbackSrc?: string,
    fallbackSources?: readonly (string | null | undefined)[],
    renderFallback?: () => React.ReactNode,
    onError?: (event: React.SyntheticEvent<HTMLImageElement>) => void,
};

type ContentProps = Omit<Props, 'fallbackSrc' | 'fallbackSources'> & { sources: string[] };

const ImageContent = ({ className, src, alt, sources, srcSet, renderFallback, loading = 'lazy', decoding = 'async', onError: onImageError, ...props }: ContentProps) => {
    const [sourceIndex, setSourceIndex] = useState(0);
    const source = sources[sourceIndex];
    const onError = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
        // An old image error must not skip a newer candidate or restart the chain.
        setSourceIndex((current) => current === sourceIndex ? current + 1 : current);
        onImageError?.(event);
    }, [onImageError, sourceIndex]);

    if (!source) return typeof renderFallback === 'function' ? renderFallback() : null;

    return <img {...props} key={source} className={className} src={source}
        srcSet={typeof src === 'string' && source === src.trim() ? srcSet : undefined} alt={alt}
        loading={loading} decoding={decoding} onError={onError} />;
};

const Image = ({ fallbackSrc, fallbackSources = [], ...props }: Props) => {
    const sources = Array.from(new Set([props.src, fallbackSrc, ...fallbackSources]
        .filter((source): source is string => typeof source === 'string' && source.trim().length > 0)
        .map((source) => source.trim())));

    // Retry only when declared URLs change, not when callers create a new array.
    return <ImageContent key={JSON.stringify(sources)} {...props} sources={sources} />;
};

export default Image;
