'use strict';

function styleSubtitleCue(node) {
    // Direction follows the cue, independently of the viewer's interface language.
    // Keep the existing safe WebVTT parser; never inject provider text as HTML.
    node.setAttribute('dir', 'auto');
    node.style.unicodeBidi = 'plaintext';
    node.style.maxWidth = 'calc(100% - 1rem)';
    node.style.boxSizing = 'border-box';
    node.style.overflowWrap = 'break-word';
    if (/[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/u.test(node.textContent || '')) {
        node.style.fontFamily = 'Tahoma, Arial, sans-serif';
        node.style.lineHeight = '1.5';
        node.style.letterSpacing = 'normal';
    }
    return node;
}

module.exports = { styleSubtitleCue };
