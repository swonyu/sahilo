// UI copy follows the selected app language; provider title metadata keeps its original language.
const en = {
    direction: 'ltr',
    cataloguesLeft: (count) => count === 1 ? '1 catalogue left to try' : `${count} catalogues left to try`,
    moreCatalogues: 'More catalogues', catalogueCount: (shown, total) => `Showing ${shown} of ${total} catalogues`,
    animeSpotlight: 'Anime spotlight', animeIntro: 'Featured anime.',
    seriesTitle: 'TV series', seriesIntro: 'Highly rated series.',
    classicsTitle: 'Classics', classicsIntro: (year) => `Movies and TV first released in ${year} or earlier · IMDb above 7.5`,
    empty: 'No titles with a confirmed rating above 7.5 are loaded yet.', discover: 'Browse titles',
    heading: 'Browse titles', intro: 'Movies, TV and anime.', surprise: 'Surprise me',
    surpriseHelp: 'IMDb above 7.5 · Press again for another suggestion. Open details when you are ready.',
    details: 'Open details', singleSuggestion: 'Only one matching title is loaded right now.',
    suggestion: (count, name, kind, rating) => `Suggestion ${count}: ${name}, ${kind}, IMDb ${rating} out of 10.`,
    loading: 'Finding highly rated titles…', failed: 'Some recommendations could not be loaded.', retry: 'Try again',
    series: 'TV show', movie: 'Movie', anime: 'Anime',
    card: (name, kind, rating) => `${name}, ${kind}, IMDb ${rating} out of 10`,
    sourceNote: 'IMDb ratings from catalog metadata. Source and episode availability varies.', aboutRatings: 'About ratings',
    featured: 'Featured titles', categories: 'Featured categories', all: 'For you', movies: 'Movies', seriesPlural: 'Series',
    tvSpotlight: 'TV spotlight', movieSpotlight: 'Movie spotlight',
    explore: (name) => `Explore ${name}`, episodes: 'Explore episodes', exploreMovie: 'Explore movie',
    controls: 'Featured title controls', play: 'Play slideshow', pause: 'Pause slideshow', show: (name) => `Show ${name}`,
    caughtUp: 'End of featured titles.', featuredUnavailable: 'Featured picks are unavailable right now.', browseNew: 'Browse more titles',
};
const ar = {
    direction: 'rtl',
    cataloguesLeft: (count) => {
        if (count === 1) return 'بقي فهرس واحد للتجربة';
        if (count === 2) return 'بقي فهرسان للتجربة';
        const lastTwo = count % 100;
        const noun = lastTwo < 3 ? 'فهرس' : lastTwo <= 10 ? 'فهارس' : 'فهرسًا';
        return `بقي ${count} ${noun} للتجربة`;
    },
    moreCatalogues: 'المزيد من الفهارس', catalogueCount: (shown, total) => `عرض ${shown} من ${total} فهرس`,
    animeSpotlight: 'أنمي مميز', animeIntro: 'عوالم واسعة وقصص لا تُنسى.',
    seriesTitle: 'مسلسلات تستحق وقتك', seriesIntro: 'مسلسلات عالية التقييم تستحق المتابعة.',
    classicsTitle: 'قديم لكن ذهبي', classicsIntro: (year) => `أفلام ومسلسلات بدأ عرضها في ${year} أو قبل ذلك · تقييم IMDb أعلى من 7.5`,
    empty: 'لم تُحمّل عناوين بتقييم مؤكد أعلى من 7.5 بعد.', discover: 'اكتشف عملاً مميزاً',
    heading: 'اكتشف عملك المفضل القادم', intro: 'أفلام ومسلسلات وأنمي تستحق الاكتشاف.', surprise: 'فاجئني',
    surpriseHelp: 'تقييم IMDb أعلى من 7.5 · اضغط مجدداً لاقتراح آخر. افتح التفاصيل عندما تختار.',
    details: 'فتح التفاصيل', singleSuggestion: 'يوجد عنوان مطابق واحد فقط محمّل حالياً.',
    suggestion: (count, name, kind, rating) => `الاقتراح ${count}: ${name}، ${kind}، تقييم IMDb ${rating} من 10.`,
    loading: 'جارٍ البحث عن أعمال عالية التقييم…', failed: 'تعذّر تحميل بعض الاقتراحات.', retry: 'حاول مجدداً',
    series: 'مسلسل', movie: 'فيلم', anime: 'أنمي',
    card: (name, kind, rating) => `${name}، ${kind}، تقييم IMDb ${rating} من 10`,
    sourceNote: 'تقييمات IMDb من بيانات الفهرس. يختلف توفر المصادر والحلقات.', aboutRatings: 'عن التقييمات',
    featured: 'أعمال مميزة', categories: 'فئات الأعمال المميزة', all: 'لك', movies: 'أفلام', seriesPlural: 'مسلسلات',
    tvSpotlight: 'مسلسلات مميزة', movieSpotlight: 'أفلام مميزة',
    explore: (name) => `استكشف ${name}`, episodes: 'استكشف الحلقات', exploreMovie: 'استكشف الفيلم',
    controls: 'التحكم في الأعمال المميزة', play: 'تشغيل العرض', pause: 'إيقاف العرض مؤقتاً', show: (name) => `عرض ${name}`,
    caughtUp: 'شاهدت هذه الترشيحات بالفعل.', featuredUnavailable: 'الترشيحات المميزة غير متاحة الآن.', browseNew: 'تصفح لاكتشاف عمل جديد',
};
const discoveryCopy = (language) => typeof language === 'string' && language.toLowerCase().startsWith('ar') ? ar : en;
module.exports = { discoveryCopy };
