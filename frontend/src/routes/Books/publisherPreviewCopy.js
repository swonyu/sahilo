// Streamio Books additions, 2026. GPL-2.0; see frontend/LICENSE.md.
function publisherPreviewCopy() {
    return {
        sectionTitle: 'Publisher previews',
        availabilityNote: 'Preview availability depends on the edition and region. Publisher previews show selected pages only; they are not full books and cannot be downloaded or saved offline.',
        isbnLabel: 'ISBN-10 or ISBN-13',
        inputPlaceholder: 'Enter the exact book ISBN',
        openPreview: 'Open publisher preview',
        googlePreviewAlt: 'Google Preview',
        invalidIsbn: 'Enter a valid ISBN-10 or ISBN-13.',
        publisherInvalid: 'The publisher could not validate this ISBN.',
        unavailable: 'No publisher preview is available for this edition or region.',
        loadError: 'The publisher preview could not be loaded.',
        timeout: 'The publisher preview took too long to respond.',
        loading: 'Loading publisher preview…',
        loaded: (page) => `Publisher preview loaded${page ? ` · page ${page}` : ''}.`,
        iframeTitle: 'Publisher book preview',
        googleBooksExit: 'Open on Google Books',
        closePreview: 'Close preview',
        forgetPage: 'Forget saved page',
    };
}

module.exports = { publisherPreviewCopy };
