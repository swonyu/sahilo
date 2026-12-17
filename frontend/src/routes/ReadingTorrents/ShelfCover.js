// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const shelf = require('./shelf');
const { canPreview, firstPageImage } = require('./shelfArtwork');
const { illustrationFor } = require('../../common/artworkFallback');
const styles = require('./reading.less');

// ponytail: serialize small-file previews; use a bounded pool if measured shelf latency warrants it.
let previewWork = Promise.resolve();
const ShelfCover = ({ identity, file }) => {
    const ref = React.useRef(null);
    const [src, setSrc] = React.useState(null);
    const { id, name, size } = file;
    React.useEffect(() => {
        const controller = new AbortController();
        let url, observer;
        setSrc(null);
        if (canPreview({ name, size }) && typeof window.IntersectionObserver === 'function') {
            observer = new window.IntersectionObserver((entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                observer.disconnect();
                previewWork = previewWork.catch(() => { /* A failed preview must not block the next file. */ }).then(async () => {
                    if (controller.signal.aborted) return;
                    const timer = setTimeout(() => controller.abort(), 8000);
                    try {
                        const blob = await shelf.load(identity, id);
                        controller.signal.throwIfAborted();
                        const { openArchive } = await import('./archive');
                        const image = await firstPageImage({ name, size }, blob, controller.signal, openArchive);
                        if (!image || controller.signal.aborted) return;
                        url = URL.createObjectURL(image); setSrc(url);
                    } finally { clearTimeout(timer); }
                }).catch(() => { /* Failed previews keep the illustration; reading remains available. */ });
            }, { rootMargin: '100px' });
            if (ref.current) observer.observe(ref.current);
        }
        return () => { observer?.disconnect(); controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [identity, id, name, size]);
    return <span ref={ref} className={styles.shelfCover} aria-hidden="true" title={src ? 'First-page image from your local file' : 'Illustrated placeholder'}
        style={{ backgroundImage: `linear-gradient(0deg, #15151bd9, transparent 70%), url("${illustrationFor(name, /\.(cbz|cbr)$/i.test(name) ? 'manga' : 'book')}")` }}>
        {src && <img src={src} alt="" width="80" height="112" decoding="async" onError={() => { URL.revokeObjectURL(src); setSrc(null); }} />}
        <small>{src ? 'First-page image' : 'Illustrated placeholder'}</small>
    </span>;
};
ShelfCover.propTypes = { identity: PropTypes.string.isRequired, file: PropTypes.shape({ id: PropTypes.string.isRequired, name: PropTypes.string.isRequired, size: PropTypes.number.isRequired }).isRequired };
module.exports = ShelfCover;
