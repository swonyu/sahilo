'use strict';

const renderer = require('@stremio/stremio-video/src/withHTMLSubtitles/subtitlesRenderer');
const { styleSubtitleCue } = require('./subtitleCueStyle');
const preview = require('./subtitlePreviewModel');

// The scoped build adapter preserves upstream cue parsing and timing, including
// sanitization, and changes only presentation of plain HTML subtitle cues.
module.exports = {
    render(cuesByTime, timeIndex) {
        const nodes = renderer.render(cuesByTime, timeIndex).map(styleSubtitleCue);
        const cues = timeIndex === -1 ? [] : cuesByTime[cuesByTime.times[timeIndex]] || [];
        preview.publish(nodes.length ? { text: nodes.map((node) => node.textContent || '').join('\n').slice(0, 2000), start: Number(cues[0]?.startTime) } : null);
        return nodes;
    },
};
