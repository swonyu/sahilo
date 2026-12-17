// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const { INTERFACE_LANGUAGE } = require('../../common/interfaceLanguage');

const filmCount = (count) => `${count} ${count === 1 ? 'film' : 'films'}`;

const COPY = {
    en: {
        views: { label: 'Services views', catalogs: 'Service catalogs', collections: 'Collections' },
        collections: {
            title: 'Movie collections', order: 'Release order', eyebrow: 'Film series · Release order',
            intro: 'Pick a film series, see where to start, and save the titles you want to watch.',
            missing: 'That collection isn’t available. Choose a collection below.',
            access: 'Open a film to see playback options from your configured sources.',
            indexAccess: 'Collections are watchlists. Open a film to see playback options from your configured sources.',
            back: 'All collections', filmsInOrder: 'Films in release order',
            filmCount,
            open: (title, count) => `Open ${title} collection, ${filmCount(count)}`,
            savedCount: (saved, total) => `${saved} of ${total} in Library`,
            libraryUnavailable: 'Library status is unavailable. Sign in or reload to add films.',
            addAll: 'Add all to Library', allSaved: 'All films in Library', saving: 'Saving films…', stopSaving: 'Stop saving',
            inLibrary: 'In Library', add: '+ Add', retry: 'Retry', couldNotAdd: 'Could not add',
            savedLabel: (title) => `${title} is in Library`,
            addLabel: (title, retry) => `${retry ? 'Retry adding' : 'Add'} ${title} to Library`,
            progress: ({ total, added, skipped, failed, remaining, busy }) => {
                if (busy) return `Saving to Library: ${total - remaining} of ${total} checked.`;
                const summary = [`${added} added`, `${skipped} already in Library`];
                if (failed.length) summary.push(`${failed.length} could not be added`);
                if (remaining) summary.push(`${remaining} still to check`);
                return `${summary.join(' · ')}.${failed.length || remaining ? ' You can retry the remaining films.' : ''}`;
            },
        },
        title: 'Streaming services', nav: 'Services', direction: 'ltr',
        intro: 'Your configured catalogs, organized by the services you know.',
        lead: 'Start with a service you know.',
        leadDescription: 'Choose a movie or series catalog to explore in Browse.',
        browseAll: 'Browse all catalogs',
        catalogCount: (count) => `${count} ${count === 1 ? 'catalog' : 'catalogs'}`,
        brandNotice: 'Service names belong to their respective owners. They identify configured catalogs and do not imply affiliation or endorsement.',
        accessBrief: 'Catalog listings do not guarantee availability or playback access.', aboutCatalogs: 'About these catalogs & rankings',
        notice: 'Service names come from configured catalog labels. A listing does not confirm current availability, your subscription, region coverage or playback access.',
        order: 'Services and catalogs are listed A–Z, not ranked by popularity. A catalog called “Popular” keeps its source’s label; its ranking has not been verified.',
        sort: 'Order services', az: 'A–Z', interest: 'US interest · Q3 2026',
        rankingDetails: 'Ranking basis & sources', interestBrief: 'Historical US engagement, not subscriber counts or current worldwide popularity.',
        interestNote: 'JustWatch user engagement in the United States, July–September 2026. This historical snapshot is not current popularity, subscriber share or worldwide demand. Ties and services without a reported figure are alphabetical; unranked services follow the ranked list. Catalogs within each service stay A–Z. Catalog names such as “Popular” remain source labels, not verified title rankings.',
        rankingSource: 'Q3 2026 report (MacTech, 6 October 2026)', attribution: 'JustWatch', unranked: 'No figure in this snapshot',
        score: (share) => `${share}% US interest · Q3 2026`,
        filter: 'Content type', all: 'Movies & series', movie: 'Movies', series: 'Series',
        source: 'Catalog source', unnamedSource: 'Unnamed catalog source',
        loading: 'Loading configured catalogs…', error: 'Configured catalogs could not be read. You can retry or continue to Browse.',
        retry: 'Try again', browse: 'Open Browse',
        unsupportedRoutes: 'Some configured service catalogs are hidden because their links cannot be opened reliably. You can still open Browse.',
        unavailableEmpty: 'No service catalogs can be shown for this view because their links cannot be opened reliably.',
        empty: 'No service-labelled catalogs are configured for this view.',
        filteredEmpty: 'No service-labelled catalogs match this content type.',
        coverage: 'Only recognized service names explicitly present in configured catalog labels appear here. Missing services do not mean they have no titles. Browse still includes other catalogs.',
        reset: 'Show movies & series',
        summary: (services, catalogs) => `${services} ${services === 1 ? 'service' : 'services'} · ${catalogs} configured ${catalogs === 1 ? 'catalog' : 'catalogs'}`,
        open: (name, type, source) => `Open ${name} · ${type}${source ? ` · ${source}` : ''} in Browse`,
    },
    ar: {
        title: 'خدمات البث', nav: 'الخدمات', direction: 'rtl',
        intro: 'مجموعاتك المُعدّة، مرتبة حسب خدمات البث التي تعرفها.',
        catalogCount: (count) => `عدد المجموعات: ${count}`,
        brandNotice: 'أسماء الخدمات مملوكة لأصحابها. تُستخدم للتعريف بالمجموعات المُعدّة، ولا تعني وجود ارتباط أو تأييد.',
        accessBrief: 'ظهور المجموعة لا يضمن توفّر العناوين أو إمكانية المشاهدة.', aboutCatalogs: 'حول المجموعات وترتيب الخدمات',
        notice: 'أسماء الخدمات مأخوذة من تسميات المجموعات المُعدّة. ظهور المجموعة لا يؤكد التوفّر الحالي أو اشتراكك أو التغطية في منطقتك أو إمكانية المشاهدة.',
        order: 'الخدمات والمجموعات مرتبة أبجديًا، وليست حسب الشعبية. تحتفظ المجموعة المسماة «Popular» بتسمية مصدرها، ولم يتم التحقق من ترتيب شعبيتها.',
        sort: 'ترتيب الخدمات', az: 'أبجديًا', interest: 'الاهتمام الأمريكي · الربع الثالث 2026',
        rankingDetails: 'أساس الترتيب والمصادر', interestBrief: 'تفاعل أمريكي تاريخي، وليس أعداد المشتركين أو الشعبية العالمية الحالية.',
        interestNote: 'تفاعل مستخدمي JustWatch في الولايات المتحدة من يوليو إلى سبتمبر 2026. هذه بيانات تاريخية وليست شعبية حالية أو حصة مشتركين أو طلبًا عالميًا. يُحسم التعادل أبجديًا، وتأتي الخدمات دون نسبة منشورة بعدها بترتيب أبجدي. تظل المجموعات داخل كل خدمة مرتبة أبجديًا. أسماء مثل «Popular» هي تسميات المصدر وليست ترتيبًا موثقًا للعناوين.',
        rankingSource: 'تقرير الربع الثالث 2026 (MacTech، 6 أكتوبر 2026)', attribution: 'JustWatch', unranked: 'لا توجد نسبة في هذه البيانات',
        score: (share) => `${share}٪ من الاهتمام الأمريكي · الربع الثالث 2026`,
        filter: 'نوع المحتوى', all: 'أفلام ومسلسلات', movie: 'أفلام', series: 'مسلسلات',
        source: 'مصدر المجموعة', unnamedSource: 'مصدر مجموعة غير مسمّى',
        loading: 'جارٍ تحميل المجموعات المُعدّة…', error: 'تعذّرت قراءة المجموعات المُعدّة. يمكنك إعادة المحاولة أو الانتقال إلى التصفّح.',
        retry: 'إعادة المحاولة', browse: 'فتح التصفّح',
        unsupportedRoutes: 'بعض مجموعات الخدمات المُعدّة مخفية لأن روابطها لا يمكن فتحها بشكل موثوق. يمكنك الانتقال إلى التصفّح.',
        unavailableEmpty: 'لا يمكن عرض مجموعات خدمات لهذا العرض لأن روابطها لا يمكن فتحها بشكل موثوق.',
        empty: 'لا توجد مجموعات مُعدّة تحمل أسماء خدمات لهذا العرض.',
        filteredEmpty: 'لا توجد مجموعات تحمل أسماء خدمات وتطابق نوع المحتوى المحدد.',
        coverage: 'تظهر هنا فقط أسماء الخدمات المعروفة والمذكورة صراحةً في تسميات المجموعات المُعدّة. غياب خدمة لا يعني عدم وجود عناوين لها. يضم التصفّح المجموعات الأخرى أيضًا.',
        reset: 'عرض الأفلام والمسلسلات',
        summary: (services, catalogs) => `عدد الخدمات: ${services} · عدد المجموعات المُعدّة: ${catalogs}`,
        open: (name, type, source) => `فتح ${name} · ${type}${source ? ` · ${source}` : ''} في التصفّح`,
    },
};
// Keep historical translations, but never let a legacy UI locale override the
// current site policy. Catalog names and source labels retain their own language.
const servicesCopy = (language = INTERFACE_LANGUAGE) => {
    void language;
    return COPY[INTERFACE_LANGUAGE.split('-')[0]] || COPY.en;
};
module.exports = { servicesCopy };
