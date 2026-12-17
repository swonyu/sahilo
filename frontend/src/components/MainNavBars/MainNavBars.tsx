// Copyright (C) 2017-2023 Smart code 203358507

import React, { memo } from 'react';
import classnames from 'classnames';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { sourceLanguage } from 'stremio/translations/sourceLanguage';
import { VerticalNavBar, HorizontalNavBar } from 'stremio/components/NavBar';
import { useContentGamepadNavigation, useVerticalNavGamepadNavigation } from 'stremio/services/GamepadNavigation';
import styles from './MainNavBars.less';
import FeedbackDialog from './FeedbackDialog';
import { servicesCopy } from 'stremio/routes/StreamingServices/servicesCopy';
import useWorkspaceAccess from 'stremio/common/useWorkspaceAccess';
import { getVisibleNavigationTabs } from 'stremio/common/addonsAccess';
import { cinemaActive } from 'stremio/common/remoteSources';
import { isWebsiteAccount } from 'stremio/core/accountStorage';
import { watchViewportFocus } from './viewportFocusRecovery';

const TABS = [
    { id: 'board', label: 'Board', icon: 'home', href: '/' },
    { id: 'discover', label: 'Discover', icon: 'discover', href: '/discover' },
    { id: 'services', label: 'Services', icon: 'discover', href: '/services' },
    { id: 'library', label: 'Library', icon: 'library', href: '/library' },
    { id: 'books', label: 'Books', logo: '/books-assets/book.svg', icon: 'library', href: '/books' },
    { id: 'manga', label: 'Manga', icon: 'library', href: '/manga' },
    { id: 'calendar', label: 'Calendar', icon: 'calendar', href: '/calendar' },
    { id: 'addons', label: 'ADDONS', icon: 'addons', href: '/addons' },
    { id: 'settings', label: 'SETTINGS', icon: 'settings', href: '/settings' },
];

type Props = {
    className: string,
    route?: string,
    query?: string,
    children?: React.ReactNode,
};

const MainNavBars = memo(({ className, route, query, children }: Props) => {
    const { t, i18n } = useTranslation();
    const { t: feedbackText } = useTranslation('streamioSources', { lng: sourceLanguage() });
    const workspace = useWorkspaceAccess();
    const [feedbackOpen, setFeedbackOpen] = React.useState(false);
    const closeFeedback = React.useCallback(() => setFeedbackOpen(false), []);
    const feedbackTab = { id: 'feedback', label: feedbackText('feedback.label'), logo: '/feedback/assets/feedback-icon.svg', href: '/feedback', external: true,
        onClick: (event: React.MouseEvent) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault(); setFeedbackOpen(true);
        } };
    const navRef = React.useRef(null);
    const contentRef = React.useRef(null);
    const mainRef = React.useRef<HTMLElement>(null);
    const headingRef = React.useRef<HTMLHeadingElement>(null);
    React.useEffect(() => watchViewportFocus(mainRef.current), [route]);

    const navRoute = route === 'continue_watching' ? 'library' : (route ?? '');
    useContentGamepadNavigation(contentRef, navRoute);
    useVerticalNavGamepadNavigation(navRef, navRoute);
    const serviceText = servicesCopy(i18n.language);
    const isArabic = i18n.language?.startsWith('ar');
    const availableTabs = cinemaActive() ? TABS.filter(({ id }) => id !== 'books' && id !== 'manga') : TABS;
    const tabs = availableTabs.map((tab) => {
        if (tab.id === 'board') {
            return { ...tab, label: isArabic ? 'الرئيسية' : 'Home', description: isArabic ? 'متابعة واقتراحات' : 'Continue & picks' };
        }
        if (tab.id === 'discover') {
            return { ...tab, label: isArabic ? 'تصفّح' : 'Browse', description: isArabic ? 'أنواع وفلاتر' : 'Genres & filters' };
        }
        if (tab.id === 'services') return { ...tab, label: serviceText.nav };
        if (tab.id === 'books') return { ...tab, label: isArabic ? 'الكتب' : 'Books' };
        return tab;
    });
    const navTabs = getVisibleNavigationTabs(tabs, { websiteAccount: isWebsiteAccount(), workspaceAccess: workspace });
    const headings: Record<string, [string, string, string]> = {
        board: ['Home', 'Continue watching and featured titles.', 'تابع المشاهدة واستكشف الصفوف المميزة في مكان واحد.'],
        home: ['Home', 'Continue watching and featured titles.', 'تابع المشاهدة واستكشف الصفوف المميزة في مكان واحد.'],
        discover: ['Browse', 'Choose a type, collection or genre to explore.', 'اختر نوعًا أو مجموعة أو تصنيفًا للتصفّح.'],
        services: [serviceText.title, serviceText.intro, serviceText.intro],
        books: ['Books', 'Read books and listen to audiobooks.', 'كتب بتراخيص مفتوحة للقراءة داخل التطبيق.'],
        manga: ['Manga', 'Read manga in this app.', 'اقرأ المانغا داخل التطبيق.'],
        library: ['Library', 'Your saved titles.', 'عناوينك المحفوظة، جاهزة متى أردت.'],
        continue_watching: ['CONTINUE_WATCHING', 'Pick up where you left off.', 'واصل المشاهدة من حيث توقفت.'],
        calendar: ['Calendar', 'Release dates, broadcast schedules and your library calendar.', 'مواعيد الإصدار وجداول البث وتقويم مكتبتك.'],
        addons: ['ADDONS', 'Catalogues and sources shared across every account on this server.', 'المجموعات ومصادر المشاهدة مشتركة بين جميع حسابات هذا الخادم.'],
        settings: ['SETTINGS', 'Manage Sahilo settings.', 'اضبط Sahilo بالطريقة التي تناسبك.'],
        search: ['Search', 'Find movies, series and more across your catalogues.', 'ابحث عن الأفلام والمسلسلات عبر مجموعاتك.'],
    };
    const heading = route ? headings[route] : undefined;
    const isHome = route === 'board' || route === 'home';
    const headerLink = route === 'discover'
        ? { href: '/', label: isArabic ? 'العودة للرئيسية' : 'Back to Home' }
        : route === 'board' || route === 'home'
            ? { href: '/discover', label: isArabic ? 'تصفّح حسب النوع' : 'Browse by genre' }
            : undefined;

    return (
        <div data-streamio-shell={true} className={classnames(className, styles['main-nav-bars-container'])}>
            <button type={'button'} className={styles['skip-content']} onClick={() => (headingRef.current ?? mainRef.current)?.focus({ preventScroll: true })}>{feedbackText('skipToContent')}</button>
            <HorizontalNavBar
                className={styles['horizontal-nav-bar']}
                route={route}
                query={query}
                backButton={false}
                searchBar={true}
                fullscreenButton={true}
                navMenu={true}
            />
            <VerticalNavBar
                ref={navRef}
                className={styles['vertical-nav-bar']}
                selected={route}
                tabs={workspace ? [...navTabs, feedbackTab] : navTabs}
            />
            {feedbackOpen && <FeedbackDialog onClose={closeFeedback} />}
            <div ref={contentRef} className={styles['nav-content-container']}>
                {heading && <header className={classnames(styles['page-heading'], { [styles['page-heading-compact']]: isHome, [styles['page-heading-discover']]: route === 'discover' })} dir={isArabic ? 'rtl' : undefined}>
                    <h1 ref={headingRef} tabIndex={-1}>{route === 'addons' && workspace
                        ? (isArabic ? 'إضافات الخادم' : 'Server add-ons')
                        : isArabic && (route === 'board' || route === 'home')
                            ? 'الرئيسية'
                            : isArabic && route === 'discover'
                                ? 'تصفّح'
                                : isArabic && route === 'books'
                                    ? 'الكتب'
                                    : isArabic && route === 'calendar'
                                        ? 'التقويم'
                                        : isArabic && route === 'manga'
                                            ? 'مانغا'
                                            : t(heading[0])}</h1>
                    {!isHome && <p>{isArabic ? heading[2] : heading[1]}</p>}
                    {headerLink && <Link className={styles['page-heading-link']} to={headerLink.href}>{headerLink.label}</Link>}
                </header>}
                <main ref={mainRef} tabIndex={-1} aria-label={'Page content'} className={styles['page-body']}>{children}</main>
            </div>
        </div>
    );
});

export default MainNavBars;

