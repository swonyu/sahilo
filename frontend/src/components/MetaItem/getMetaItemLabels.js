// Streamio card presentation additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Card presentation labels only. IDs, deep links and saved-library data are not inferred here.
const TYPE_LABELS = Object.freeze({ movie: 'Movie', series: 'Series', anime: 'Anime' });

const getMetaItemLabels = ({ name, type, releaseInfo }) => {
    const title = typeof name === 'string' ? name : '';
    const releaseLabel = typeof releaseInfo === 'string' ? releaseInfo.trim() : '';
    const typeLabel = Object.hasOwn(TYPE_LABELS, type) ? TYPE_LABELS[type] : 'Title';
    const secondaryLabel = [releaseLabel, typeLabel].filter(Boolean).join(' · ');
    return {
        releaseLabel,
        typeLabel,
        secondaryLabel,
        accessibleName: [title, secondaryLabel].filter(Boolean).join(' · '),
    };
};

module.exports = getMetaItemLabels;
